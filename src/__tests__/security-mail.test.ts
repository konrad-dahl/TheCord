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
import { SECURITY_ALERT_KINDS, SETUP_WINDOW_MS, queueSecurityAlert, requestPlace, securityLogLinks, securityMail, setMailRetryDelay, setSetupWindow, settleMail, type SecurityAlertKind } from "@/lib/security-mail";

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
    expect(sent[0].text).toContain("https://thecord.konradsystems.se/en/settings#settings-security");
    expect(sent[0].text).toContain("https://thecord.konradsystems.se/settings#settings-security");
    expect(sent[0].html).toContain('href="https://thecord.konradsystems.se/en/settings#settings-security"');
    expect(sent[0].html).toContain('href="https://thecord.konradsystems.se/settings#settings-security"');
  });

  // What Clerk holds of the sign-in, seen by the comparison at the next sign-in: marked as Clerk's, in the log and in the words
  const changes: Array<[string, Partial<ClerkUserState>, Partial<ClerkUserState>, string]> = [
    ["SECOND_FACTOR_ADDED", {}, { secondFactor: true }, "A second factor was added to your sign-in at Clerk"],
    ["SECOND_FACTOR_REMOVED", { secondFactor: true }, {}, "A second factor was removed from your sign-in at Clerk"],
    ["PASSKEY_ADDED", {}, { passkeys: ["pk1"] }, "A passkey was added to your sign-in at Clerk"],
    ["PASSKEY_REMOVED", { passkeys: ["pk1"] }, {}, "A passkey was removed from your sign-in at Clerk"],
    ["BACKUP_CODES_REGENERATED", {}, { backupCodes: true }, "Backup codes were made for your sign-in at Clerk"],
  ];
  for (const [kind, before, after, words] of changes) {
    it(`${kind}: ${words.toLowerCase()}`, async () => {
      await known(before);
      await recordSecurityChanges(person() as never, clerkState(after), origin);
      await settleMail();
      expect(db.events.map((event) => event.kind)).toEqual([kind]);
      expect(db.events[0].detail).toBe("at-clerk");
      expect(sent).toHaveLength(1);
      expect(sent[0].subject).toContain(words);
      expect(sent[0].text).toContain("hos Clerk");
      expect(sent[0].text).toContain("Device: Firefox on Linux");
      expect(sent[0].text).toContain("Place: Uppsala, SE");
      expect(sent[0].text).toContain("/en/settings");
    });
  }

  // The kinds TheCord's own second step writes (second-factor-events.test.ts runs them through the routes); here, what each mail says
  const own: Array<[SecurityAlertKind, string, string]> = [
    ["SECOND_FACTOR_ADDED", "An authenticator app was set up for your account", "En autentiseringsapp ställdes in för ditt konto"],
    ["SECOND_FACTOR_REMOVED", "The authenticator app was removed from your account", "Autentiseringsappen togs bort från ditt konto"],
    ["PASSKEY_ADDED", "A passkey was added to your account", "En passkey lades till på ditt konto"],
    ["PASSKEY_REMOVED", "A passkey was removed from your account", "En passkey togs bort från ditt konto"],
    ["BACKUP_CODES_REGENERATED", "Backup codes were made for your account", "Reservkoder skapades för ditt konto"],
    ["BACKUP_CODE_USED", "A backup code was used on your account", "En reservkod användes på ditt konto"],
    ["SECOND_FACTOR_LOCKED", "The second step of your account was locked after five wrong codes", "Andra steget på ditt konto låstes efter fem felaktiga koder"],
  ];
  for (const [kind, en, sv] of own) {
    it(`${kind} made in TheCord: one mail in both languages that says what to do if it was not the person`, async () => {
      await recordSecurityEvent("u1", kind, origin);
      await settleMail();
      expect(sent).toHaveLength(1);
      expect(sent[0].subject).toBe(`TheCord: ${en} / ${sv}`);
      expect(sent[0].text).toContain(`${en}.`);
      expect(sent[0].text).toContain(`${sv}.`);
      expect(sent[0].text).toContain("If it was not");
      expect(sent[0].text).toContain("Var det inte du");
      expect(sent[0].html).toContain("Open the security log");
      expect(sent[0].html).toContain("Öppna säkerhetsloggen");
    });
  }

  it("covers every kind marked as an alert, and only kinds the log has", () => {
    const covered = ["SIGN_IN_NEW_BROWSER", ...own.map(([kind]) => kind)].sort();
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

describe("one mail for what was done together", () => {
  afterEach(() => setSetupWindow(SETUP_WINDOW_MS));

  it("says everything a set-up added in one mail, and the lines of two kinds that are no set-up as a change in several ways", () => {
    const origins = [origin];
    const setup = securityMail({ kinds: ["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED", "PASSKEY_ADDED"], origins }, "a@example.test", {});
    expect(setup.subject).toBe("TheCord: Two-step sign-in was set up on your account / Tvåstegsinloggning ställdes in på ditt konto");
    expect(setup.text).toContain("- An authenticator app was set up for your account");
    expect(setup.text).toContain("- En passkey lades till på ditt konto");
    const mixed = securityMail({ kinds: ["PASSKEY_REMOVED", "SECOND_FACTOR_ADDED"], origins }, "a@example.test", {});
    expect(mixed.subject).toContain("Your sign-in was changed in several ways");
    expect(mixed.text).toContain("someone else has your sign-in: open the security log, remove the authenticator app or passkey you did not add");
  });

  it("names every device that was seen, once, when the lines came from more than one", () => {
    const mail = securityMail(
      { kinds: ["SECOND_FACTOR_ADDED", "PASSKEY_ADDED"], origins: [origin, origin, { device: "Chrome on Windows", place: null }] },
      "a@example.test",
      {},
    );
    expect(mail.text).toContain("Device: Firefox on Linux / Chrome on Windows");
    expect(mail.text).toContain("Place: Uppsala, SE");
  });

  it("holds a set-up's first mail for the window and takes what else is mailed in it, and a later change is sent at once", async () => {
    setSetupWindow(40);
    queueSecurityAlert("u1", ["SECOND_FACTOR_ADDED", "BACKUP_CODES_REGENERATED"], origin, { setup: true });
    queueSecurityAlert("u1", "PASSKEY_ADDED", origin);
    expect(sent).toHaveLength(0);
    await settleMail();
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("- A passkey was added to your account");
    queueSecurityAlert("u1", "PASSKEY_REMOVED", origin);
    await settleMail();
    expect(sent).toHaveLength(2);
  });

  it("does not take what was seen at Clerk into a set-up, and the window is one person's", async () => {
    db.users.set("u2", { id: "u2", email: "b@example.test", orphanedAt: null });
    setSetupWindow(40);
    queueSecurityAlert("u1", "SECOND_FACTOR_ADDED", origin, { setup: true });
    queueSecurityAlert("u1", "PASSKEY_ADDED", origin, { atClerk: true });
    queueSecurityAlert("u2", "PASSKEY_ADDED", origin);
    await settleMail();
    expect(sent.map((mail) => mail.to).sort()).toEqual(["a@example.test", "a@example.test", "b@example.test"]);
  });

  it("queues nothing for kinds that are no alerts", async () => {
    setSetupWindow(40);
    queueSecurityAlert("u1", ["SESSION_ENDED", "STEP_UP_USED"], origin, { setup: true });
    await settleMail();
    expect(sent).toHaveLength(0);
  });
});

describe("the link to the log", () => {
  it("is the settings page of the reader's language, at the log, on the main origin", () => {
    expect(securityLogLinks({})).toEqual({ en: "https://thecord.konradsystems.se/en/settings#settings-security", sv: "https://thecord.konradsystems.se/settings#settings-security" });
    expect(securityLogLinks({ MAIN_ORIGIN: "https://main.example.test/" })).toEqual({
      en: "https://main.example.test/en/settings#settings-security",
      sv: "https://main.example.test/settings#settings-security",
    });
    // a value that is no address is not used, and the chat origin is never the main one by accident
    expect(securityLogLinks({ MAIN_ORIGIN: "javascript:alert(1)" }).en).toBe("https://thecord.konradsystems.se/en/settings#settings-security");
  });

  it("has the id the settings page gives the log's section", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync(new URL("../site/pages/SettingsPage.tsx", import.meta.url), "utf8");
    expect(page).toContain('id="settings-security"');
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
