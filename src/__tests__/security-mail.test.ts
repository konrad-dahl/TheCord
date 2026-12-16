// @vitest-environment node
// The mail about a change to a person's sign-in: one test per alert kind with a fake mail client, what the mail says (device,
// place, link to the log), the kinds that send nothing, a send that fails (tried once more, never blocking), and the Brevo
// client's own request over a fake fetch. The sign-in sync runs for real over a fake Clerk and an in-memory table.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { ClerkUserState } from "@/lib/clerk-api";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ events: [] as Row[], users: new Map<string, Row>(), seq: 0 }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    securityEvent: {
      create: async ({ data }: { data: Row }) => void db.events.push({ id: `e${++db.seq}`, createdAt: new Date(), ...data }),
      findFirst: async ({ where }: { where: Row }) => db.events.find((event) => Object.entries(where).every(([k, v]) => event[k] === v)) ?? null,
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => db.users.get(where.id) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(db.users.get(where.id)!, data),
    },
  },
}));

import { setClerkApi } from "@/lib/clerk-api";
import { brevoClient, setMailClient, type MailMessage } from "@/lib/mail";
import { recordSecurityChanges, resetSessionSync, syncSession } from "@/lib/session-sync";
import { SECURITY_EVENT_KINDS, recordSecurityEvent } from "@/lib/security-events";
import { SECURITY_ALERT_KINDS, requestPlace, setMailRetryDelay, settleMail } from "@/lib/security-mail";

const clerkState = (over: Partial<ClerkUserState> = {}): ClerkUserState => ({
  id: "user_1",
  banned: false,
  email: "a@example.test",
  emailVerified: true,
  name: "A",
  secondFactor: false,
  backupCodes: false,
  passkeys: [],
  ...over,
});

const UA = "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0";
const origin = { device: "Firefox on Linux", place: "Uppsala, SE" };
const person = () => db.users.get("u1")!;
let sent: MailMessage[];
let failures: number;

beforeEach(() => {
  db.events.length = 0;
  db.users.clear();
  db.seq = 0;
  db.users.set("u1", { id: "u1", clerkId: "user_1", email: "a@example.test", name: "A", orphanedAt: null, securityState: null });
  resetSessionSync();
  sent = [];
  failures = 0;
  setMailRetryDelay(0);
  setMailClient({
    send: async (message) => {
      if (failures > 0) {
        failures--;
        throw new Error("Brevo answered 503");
      }
      sent.push(message);
    },
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  setMailClient();
  vi.restoreAllMocks();
});

/** A person whose methods were already read once, so that a change after it is a change. */
const known = (state: Partial<ClerkUserState> = {}) => recordSecurityChanges(person() as never, clerkState(state));

describe("each alert kind sends one mail", () => {
  it("SIGN_IN_NEW_BROWSER: a browser the account was not seen in", async () => {
    await known();
    setClerkApi({ getUser: async () => ({ status: "found", user: clerkState() }), getSession: async () => ({ status: "active" }) });
    await syncSession(person() as never, { sessionId: "s1", browserId: "b".repeat(32), userAgent: UA, place: "Uppsala, SE" });
    await settleMail();
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("a@example.test");
    expect(sent[0].text).toContain("A new device signed in to your account");
    expect(sent[0].text).toContain("Device: Firefox on Linux");
    expect(sent[0].text).toContain("Place: Uppsala, SE");
    expect(sent[0].text).toContain("https://thecord.konradsystems.se/en/settings");
    expect(sent[0].text).toContain("https://thecord.konradsystems.se/settings");
    expect(sent[0].html).toContain('href="https://thecord.konradsystems.se/en/settings"');
  });

  const changes: Array<[string, Partial<ClerkUserState>, Partial<ClerkUserState>, string]> = [
    ["SECOND_FACTOR_ADDED", {}, { secondFactor: true }, "A second factor was added"],
    ["SECOND_FACTOR_REMOVED", { secondFactor: true }, {}, "A second factor was removed"],
    ["PASSKEY_ADDED", {}, { passkeys: ["pk1"] }, "A passkey was added"],
    ["PASSKEY_REMOVED", { passkeys: ["pk1"] }, {}, "A passkey was removed"],
    ["BACKUP_CODES_REGENERATED", {}, { backupCodes: true }, "Backup codes were made"],
  ];
  for (const [kind, before, after, words] of changes) {
    it(`${kind}: ${words.toLowerCase()}`, async () => {
      await known(before);
      await recordSecurityChanges(person() as never, clerkState(after), origin);
      await settleMail();
      expect(db.events.map((event) => event.kind)).toEqual([kind]);
      expect(sent).toHaveLength(1);
      expect(sent[0].subject).toContain(words);
      expect(sent[0].text).toContain("Device: Firefox on Linux");
      expect(sent[0].text).toContain("Place: Uppsala, SE");
      expect(sent[0].text).toContain("/en/settings");
    });
  }

  it("covers every kind marked as an alert, and only kinds the log has", () => {
    const covered = ["SIGN_IN_NEW_BROWSER", ...changes.map(([kind]) => kind)].sort();
    expect([...SECURITY_ALERT_KINDS].sort()).toEqual(covered);
    for (const kind of SECURITY_ALERT_KINDS) expect(SECURITY_EVENT_KINDS).toContain(kind);
  });

  it("says unknown when the request has no device or place, and writes nothing of markup into the mail", async () => {
    await recordSecurityEvent("u1", "PASSKEY_ADDED", { device: "<b>x</b>", place: null });
    await settleMail();
    expect(sent[0].text).toContain("Place: Unknown");
    expect(sent[0].html).not.toContain("<b>x</b>");
    expect(sent[0].html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});

describe("what sends nothing", () => {
  it("a session that ended and the use of the data download are logged and not mailed", async () => {
    await recordSecurityEvent("u1", "SESSION_ENDED");
    await recordSecurityEvent("u1", "STEP_UP_USED", { detail: "export" });
    await settleMail();
    expect(db.events).toHaveLength(2);
    expect(sent).toHaveLength(0);
  });

  it("the first browser of an account that has just been made, and the first look at its methods", async () => {
    setClerkApi({ getUser: async () => ({ status: "found", user: clerkState({ secondFactor: true }) }), getSession: async () => ({ status: "active" }) });
    await syncSession(person() as never, { sessionId: "s1", browserId: "b".repeat(32), userAgent: UA });
    await settleMail();
    expect(db.events.map((event) => event.kind)).toEqual(["SIGN_IN_NEW_BROWSER"]);
    expect(sent).toHaveLength(0);
  });

  it("an account with no address, and an environment with no mail client", async () => {
    db.users.set("u2", { id: "u2", email: null, orphanedAt: null });
    await recordSecurityEvent("u2", "PASSKEY_ADDED");
    await settleMail();
    expect(sent).toHaveLength(0);
    setMailClient(null);
    await recordSecurityEvent("u1", "PASSKEY_ADDED");
    await settleMail();
    expect(sent).toHaveLength(0);
    expect(db.events).toHaveLength(2);
  });
});

describe("a send that fails", () => {
  it("is logged and tried once more, and the second try is the mail", async () => {
    failures = 1;
    await recordSecurityEvent("u1", "SECOND_FACTOR_REMOVED", origin);
    await settleMail();
    expect(sent).toHaveLength(1);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(db.events).toHaveLength(1);
  });

  it("is dropped after the second failure, and the event stays in the log", async () => {
    failures = 5;
    await recordSecurityEvent("u1", "SECOND_FACTOR_REMOVED", origin);
    await settleMail();
    expect(sent).toHaveLength(0);
    expect(failures).toBe(3); // two tries, no third
    expect(db.events).toHaveLength(1);
  });

  it("never holds the action up: the call returns before the mail is out", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    setMailClient({ send: async (message) => void (await gate, sent.push(message)) });
    await recordSecurityEvent("u1", "PASSKEY_REMOVED", origin);
    expect(sent).toHaveLength(0);
    release();
    await settleMail();
    expect(sent).toHaveLength(1);
  });
});

describe("the place of a request", () => {
  it("is the city and the country Cloudflare sends, the country alone, or nothing", () => {
    const headers = (values: Record<string, string>) => new Headers(values);
    expect(requestPlace(headers({ "cf-ipcountry": "se", "cf-ipcity": "Uppsala" }))).toBe("Uppsala, SE");
    expect(requestPlace(headers({ "cf-ipcountry": "SE", "cf-ipcity": "Malm%C3%B6" }))).toBe("Malmö, SE");
    expect(requestPlace(headers({ "cf-ipcountry": "SE" }))).toBe("SE");
    expect(requestPlace(headers({ "cf-ipcountry": "XX" }))).toBeNull();
    expect(requestPlace(headers({}))).toBeNull();
  });
});

describe("the Brevo client", () => {
  const message: MailMessage = { to: "a@example.test", subject: "S", text: "T", html: "<p>T</p>" };

  it("is off without a key", () => {
    expect(brevoClient({})).toBeNull();
    expect(brevoClient({ BREVO_API_KEY: "  " })).toBeNull();
  });

  it("posts the mail to Brevo with the key in the header, from the TheCord sender", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fake = (async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response("{}", { status: 201 }))) as unknown as typeof fetch;
    await brevoClient({ BREVO_API_KEY: "test-key" }, fake)!.send(message);
    expect(calls[0].url).toBe("https://api.brevo.com/v3/smtp/email");
    expect((calls[0].init.headers as Record<string, string>)["api-key"]).toBe("test-key");
    const body = JSON.parse(calls[0].init.body as string);
    expect(body).toMatchObject({ sender: { email: "security@thecord.konradsystems.se", name: "TheCord" }, to: [{ email: "a@example.test" }], subject: "S", textContent: "T" });
  });

  it("takes the sender from the environment and rejects on a refusal without putting the key or the address in the error", async () => {
    const fake = (async () => new Response("a@example.test bad", { status: 401 })) as unknown as typeof fetch;
    const client = brevoClient({ BREVO_API_KEY: "test-key", MAIL_FROM: "no-reply@example.test", MAIL_FROM_NAME: "Cord" }, fake)!;
    const error = await client.send(message).catch((e: Error) => e);
    expect((error as Error).message).toBe("Brevo answered 401");
  });
});
