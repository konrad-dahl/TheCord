// The direct messages through the mounted screens, with the encryption switch on: two people set their devices up on the identity
// screens, open a conversation, exchange messages in the composer and the list, and the database holds ciphertext only. The device is the
// real one (the wasm engine behind the page's own `E2eeClient`, the worker stood in for by a function call) and the server is the real
// /api/e2ee routes on an in-memory database; only the session and the plaintext conversation routes are stood in for. The screens are
// what the chat pages mount: EncryptedDirectWorkspace under the same providers the page uses, E2eeProvider, DirectProvider (its stream
// is the real event bus the routes publish to) and BlocksProvider.
import { webcrypto } from "node:crypto";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session, type Who } from "./e2ee-helpers";
import { loadModule, newBrowser, type Browser } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import { PanelTrack } from "@/components/chat/Panels";
import DirectProvider from "@/components/direct/DirectProvider";
import EncryptedDirectWorkspace from "@/components/direct/EncryptedDirectWorkspace";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import type { ConversationSummary } from "@/lib/direct";
import { E2eeApi } from "@/lib/e2ee/api";
import { E2eeClient } from "@/lib/e2ee/client";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { createHandler } from "@/lib/e2ee/handler";
import type { Reply, Request } from "@/lib/e2ee/rpc";
import { Vault } from "@/lib/e2ee/vault";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 120_000 });

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/meddelanden" }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));
vi.mock("@/lib/direct", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/direct")>()),
  mayMessage: async (a: string, b: string) => {
    const servers = (id: string) => db.current.tables.member.rows.filter((m) => m.userId === id).map((m) => m.serverId);
    return servers(a).some((s) => servers(b).includes(s));
  },
}));

const A = people.alice;
const B = people.bob;
const CONVERSATION = "11111111-1111-4111-8111-111111111111";
const publicUser = (p: { id: string; name: string }) => ({ id: p.id, name: p.name, avatarId: null });

// ---- what stands in for the browser ----

/** The Worker the page's client talks to, run in this thread over the real handler. */
class InlineWorker {
  onmessage: ((event: MessageEvent<Reply>) => void) | null = null;
  constructor(private handle: (request: Request) => Promise<Reply>) {}
  postMessage(request: Request) {
    void this.handle(request).then((reply) => setTimeout(() => this.onmessage?.({ data: reply } as MessageEvent<Reply>), 0));
  }
  terminate() {}
}

/** The person's stream: the real event bus the routes publish to, in the shape of an EventSource. */
class BusEventSource {
  static CLOSED = 2;
  static user: string | null = null;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Array<(message: { data: string }) => void>>();
  private stop: () => void;
  constructor(readonly url: string) {
    this.stop = subscribeUser(BusEventSource.user!, (event: DirectEvent) => {
      for (const listener of this.listeners.get(event.type) ?? []) listener({ data: JSON.stringify(event) });
    });
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
    }, 0);
  }
  addEventListener(type: string, listener: (message: { data: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.readyState = BusEventSource.CLOSED;
    this.stop();
  }
}

/** The plaintext half of the server, as far as the screens ask it: the list of conversations and the old messages. */
const plaintext = {
  legacy: [] as { id: string; content: string; author: { id: string; name: string; avatarId: null }; sentAt: string }[],
  requests: [] as string[],
};

let who: Who = "alice";
const browsers = new Map<string, Browser>();
const mounted: { root: Root; container: HTMLDivElement }[] = [];

/** One `fetch` for the page: the e2ee routes are the real ones, as the person whose screen is on. */
function pageFetch(person: Who) {
  const e2ee = routeFetch(person);
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    plaintext.requests.push(`${init?.method ?? "GET"} ${url}`);
    if (url.startsWith("/api/e2ee")) return e2ee(url, init as never);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (url.startsWith("/api/conversations/unread")) return json({ total: 0 });
    if (url.startsWith(`/api/conversations/${CONVERSATION}/messages`)) return json({ messages: plaintext.legacy.map((m) => ({ ...m, clientId: m.id, status: "SENT", sequence: 1, conversationId: CONVERSATION, createdAt: m.sentAt, editedAt: null, attachments: [] })) });
    if (url.startsWith("/api/conversations")) return json({ conversations: [listRow(person)], unreadTotal: 0 });
    return json({});
  };
}

const listRow = (person: Who): ConversationSummary => {
  const other = person === "alice" ? B : A;
  const old = plaintext.legacy[plaintext.legacy.length - 1];
  return {
    id: CONVERSATION,
    other: publicUser(other),
    last: old ? { excerpt: old.content, sentAt: old.sentAt, authorId: old.author.id } : null,
    unread: 0,
    e2eeGroupId: null,
    legacy: plaintext.legacy.length > 0,
  };
};

async function engineFor(person: Who, browser: Browser): Promise<E2eeEngine> {
  return Engine.create({
    enabled: true,
    profile: people[person].id,
    Mls: await loadModule(),
    store: browser.store,
    vault: new Vault(browser.keys),
    locks: browser.locks,
    api: new E2eeApi(routeFetch(person)),
  });
}

/** The page's client over a device: what `E2eeClient.open` makes in a browser, with the worker in this thread. */
const openDevice = (person: Who, browser: Browser) => () => E2eeClient.open({ enabled: true, profile: people[person].id, createWorker: () => new InlineWorker(createHandler(() => engineFor(person, browser))) as unknown as Worker });

interface Screen {
  container: HTMLElement;
  unmount: () => Promise<void>;
}

/** The messages page for a person as the server draws it: the workspace under the providers, on that person's browser. */
async function mount(person: Who, options: { browser?: string; active?: boolean; lang?: Lang; node?: ReactNode } = {}): Promise<Screen> {
  who = person;
  BusEventSource.user = people[person].id;
  const browserKey = options.browser ?? person;
  if (!browsers.has(browserKey)) browsers.set(browserKey, newBrowser());
  const browser = browsers.get(browserKey)!;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  const other = person === "alice" ? B : A;
  const active = options.active === false ? null : { id: CONVERSATION, other: publicUser(other), canSend: true };
  await act(async () =>
    root.render(
      <I18nProvider lang={options.lang ?? "en"}>
        <DebugProvider>
          <BlocksProvider initial={[]}>
            <DirectProvider initialUnread={0}>
              <E2eeProvider enabled profile={people[person].id} open={openDevice(person, browser)}>
                <PanelTrack className="server-chat-page has-panels direct-page" initial={active ? "chat" : "drawer"}>
                  <EncryptedDirectWorkspace viewer={publicUser(people[person])} initialConversations={[listRow(person)]} initialNow={new Date().toISOString()} active={active} />
                </PanelTrack>
              </E2eeProvider>
            </DirectProvider>
          </BlocksProvider>
        </DebugProvider>
      </I18nProvider>,
    ),
  );
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
      mounted.splice(mounted.findIndex((m) => m.root === root), 1);
    },
  };
}

/** Aborts when the running test is out of time. */
let timeUp: AbortSignal;

/**
 * Lets what the page started finish: the worker, the routes, the stream. It waits for the condition itself, not for a number
 * of rounds, since a loaded machine takes longer for the same work. The test's time limit is the only limit, and reaching it
 * says what never came.
 */
async function settle(until: () => boolean | Promise<boolean>, what: string) {
  const signal = timeUp;
  const report = () => console.error(`Never reached: ${what}\n${document.body.textContent}`);
  signal.addEventListener("abort", report, { once: true });
  try {
    while (!(await until())) {
      signal.throwIfAborted();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });
    }
  } finally {
    signal.removeEventListener("abort", report);
  }
}
const text = () => document.body.textContent ?? "";
const button = (label: string | RegExp) => [...document.querySelectorAll("button")].find((b) => (typeof label === "string" ? b.textContent?.includes(label) : label.test(b.textContent ?? "")));
const click = async (el: Element | null | undefined) => {
  if (!el) throw new Error(`nothing to click\n${text()}`);
  await act(async () => (el as HTMLElement).click());
};
const typeInto = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const composer = () => document.querySelector<HTMLTextAreaElement>("textarea.message-input-field");
const send = async (value: string) => {
  await settle(() => !!composer(), "the composer");
  await typeInto(composer()!, value);
  await click(document.querySelector("button.message-send"));
};

/** The first device of a person, through the screens: the recovery key is shown, the box is ticked, the set-up finishes. */
async function setUp(person: Who) {
  const screen = await mount(person, { active: true });
  await settle(() => !!document.querySelector(".e2ee-recovery code"), "the recovery key");
  const key = document.querySelector(".e2ee-recovery code")!.textContent!;
  expect(key).toMatch(/^([A-Z0-9]{5}-){10}[A-Z0-9]{5}$/);
  await click(document.querySelector(".e2ee-ack input"));
  await click(button("Finish set-up"));
  // The device is ready when the identity screen is gone and the conversation says where it stands: a composer, or the note that the
  // other person has not set up yet, or that this device waits to be added to a group the other made first
  const standing = () => !!composer() || text().includes(dictionary.en.direct.sealedJoining) || /not set up encryption yet/.test(text());
  await settle(standing, "a ready device");
  await screen.unmount();
  return key;
}

beforeEach(({ signal }) => {
  timeUp = signal;
  // jsdom has no Web Crypto of its own; the device wants the real one
  vi.stubGlobal("crypto", webcrypto);
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push({ id: "m1", userId: A.id, serverId: "s1", role: "OWNER" }, { id: "m2", userId: B.id, serverId: "s1", role: "GUEST" });
  const [one, two] = [A.id, B.id].sort();
  db.current.tables.conversation.rows.push({ id: CONVERSATION, userOneId: one, userTwoId: two });
  browsers.clear();
  plaintext.legacy = [];
  plaintext.requests = [];
  vi.stubGlobal("EventSource", BusEventSource);
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => pageFetch(who)(input, init));
  vi.stubGlobal("alert", vi.fn());
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  window.HTMLElement.prototype.scrollTo = vi.fn();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("two people exchange direct messages through the mounted screens", () => {
  it("sets each device up on the identity screens, then sends and reads messages that the database holds only as ciphertext", async () => {
    const aliceKey = await setUp("alice");
    await setUp("bob");
    expect(aliceKey).not.toBe("");
    expect(db.current.tables.e2eeDevice.rows.filter((d) => !d.revokedAt)).toHaveLength(2);

    // Alice opens the conversation: the screen makes the group, adds Bob's device and says the conversation is encrypted
    const alice = await mount("alice");
    await settle(() => !!composer(), "Alice's composer");
    expect(text()).toContain(dictionary.en.direct.sealedNote);
    expect(document.querySelector(".message-input-hint")?.textContent).toBe(dictionary.en.direct.sealedHint);
    expect(document.querySelector(".composer-attach")).toBeNull();
    await send("hello Bob, the secret is 7f3a-needle");
    await settle(() => /7f3a-needle/.test(document.querySelector(".chat-feed")?.textContent ?? ""), "Alice's own message in her list");
    await alice.unmount();

    // Bob opens it on his own device: the welcome is taken, Alice's message is read and shown
    const bob = await mount("bob");
    await settle(() => /7f3a-needle/.test(document.querySelector(".chat-feed")?.textContent ?? ""), "Alice's message on Bob's screen");
    await send("and hello back, answer 91c2-needle");
    await settle(() => /91c2-needle/.test(document.querySelector(".chat-feed")?.textContent ?? ""), "Bob's reply in his list");
    await bob.unmount();

    // Alice comes back (a reload: a new page on the same browser) and reads the reply
    const again = await mount("alice");
    await settle(() => /91c2-needle/.test(document.querySelector(".chat-feed")?.textContent ?? ""), "Bob's reply on Alice's screen");
    expect(document.querySelector(".chat-feed")?.textContent).toContain("7f3a-needle");
    await again.unmount();

    // The database holds the two messages as ciphertext rows and not a word of them
    const stored = db.current.tables.e2eeMessage.rows;
    expect(stored.length).toBeGreaterThanOrEqual(2);
    const dump = db.current.dump();
    for (const needle of ["7f3a-needle", "91c2-needle", "hello Bob", "hello back"]) expect(dump).not.toContain(needle);
    for (const row of stored) expect(Buffer.isBuffer(row.ciphertext) || row.ciphertext instanceof Uint8Array).toBe(true);
    // and no plaintext route was used to send them
    expect(plaintext.requests.filter((r) => r.startsWith("POST /api/conversations/") && r.includes("/messages"))).toEqual([]);
  });

  it("reads a message that arrives while the screen is open, from the stream's event", async () => {
    await setUp("alice");
    await setUp("bob");
    const alice = await mount("alice");
    await settle(() => !!composer(), "Alice's composer");

    // Bob's device (his own browser, no screen) writes into the conversation: the route tells Alice's stream, and her screen reads it
    const bob = await engineFor("bob", browsers.get("bob")!);
    await bob.open();
    await bob.dm.open(CONVERSATION, A.id);
    await bob.dm.send(CONVERSATION, { text: "pushed while you watch, 55d0-needle" });
    await settle(() => /55d0-needle/.test(document.querySelector(".chat-feed")?.textContent ?? ""), "the live message on Alice's screen");
    expect(db.current.dump()).not.toContain("55d0-needle");
    await alice.unmount();
  });

  it("edits and deletes a message of one's own through the list, and the other person's screen follows", async () => {
    await setUp("alice");
    await setUp("bob");
    const feed = () => document.querySelector(".chat-feed")?.textContent ?? "";
    const alice = await mount("alice");
    await send("first draft, typo 3b8e-needle");
    await settle(() => /3b8e-needle/.test(feed()) && !!document.querySelector(".chat-feed .message-status-sent"), "the message, sent");

    // Edit: the pencil on the message (shown while the pointer is over it), the new text, Save
    const hover = async () => act(async () => document.querySelector<HTMLElement>(".chat-feed [data-message-id]")?.focus());
    await hover();
    await click(document.querySelector(`.chat-feed button[aria-label="${dictionary.en.chat.edit}"]`));
    await typeInto(document.querySelector<HTMLTextAreaElement>(".message-edit-textarea")!, "second draft, fixed c9a1-needle");
    await click(button(dictionary.en.chat.save));
    await settle(() => /c9a1-needle/.test(feed()) && !/3b8e-needle/.test(feed()), "the edited text");
    await alice.unmount();

    // Bob reads the edited message, not the first draft
    const bob = await mount("bob");
    await settle(() => /c9a1-needle/.test(feed()), "the edit on Bob's screen");
    expect(feed()).not.toContain("3b8e-needle");
    await bob.unmount();

    // Delete: the cross on the message, the question, the confirmation
    const again = await mount("alice");
    await settle(() => /c9a1-needle/.test(feed()), "the message after a reload");
    await hover();
    await click(document.querySelector(`.chat-feed button[aria-label="${dictionary.en.chat.delete}"]`));
    await click([...document.querySelectorAll(".message-confirm button")].find((b) => b.textContent === dictionary.en.chat.delete));
    await settle(() => !/c9a1-needle/.test(feed()), "the message gone from Alice's list");
    await again.unmount();
    const last = await mount("bob");
    await settle(() => !!composer(), "Bob's composer");
    await settle(() => !/c9a1-needle/.test(feed()), "the message gone from Bob's list");
    await last.unmount();

    const dump = db.current.dump();
    for (const needle of ["3b8e-needle", "c9a1-needle"]) expect(dump).not.toContain(needle);
  });
});

describe("a conversation that holds plaintext from before the switch", () => {
  it("shows it in a list of its own, labelled legacy and not encrypted, read-only, apart from the encrypted messages", async () => {
    plaintext.legacy = [
      { id: "old-1", content: "an old plaintext line from Bob", author: publicUser(B), sentAt: "2026-12-01T10:00:00.000Z" },
      { id: "old-2", content: "and another one, readable", author: publicUser(A), sentAt: "2026-12-01T10:05:00.000Z" },
    ];
    await setUp("alice");
    await setUp("bob");
    const alice = await mount("alice");
    await settle(() => !!composer(), "the composer");
    await send("a new encrypted one, 6d21-needle");
    await settle(() => /6d21-needle/.test(document.querySelector(".chat-feed")?.textContent ?? ""), "the encrypted message");

    const legacy = document.querySelector("[data-legacy-list]")!;
    expect(legacy).not.toBeNull();
    expect(legacy.textContent).toContain(dictionary.en.direct.legacyTitle);
    expect(legacy.textContent).toContain("an old plaintext line from Bob");
    expect(legacy.textContent).toContain("and another one, readable");
    // read-only: no field, no button that changes a message
    expect(legacy.querySelector("textarea, input, [contenteditable]")).toBeNull();
    expect([...legacy.querySelectorAll("button")].map((b) => b.textContent)).not.toContain(dictionary.en.chat.send);
    // apart: the legacy lines are not in the encrypted list, and the encrypted line is not in the legacy one
    expect(document.querySelector(".chat-feed")?.textContent).not.toContain("an old plaintext line");
    expect(legacy.textContent).not.toContain("6d21-needle");
    // the list of conversations says it is not encrypted
    expect(document.querySelector(".direct-row-legacy")?.textContent).toBe(dictionary.en.direct.legacy);
    await alice.unmount();
  });

  it("is labelled in Swedish on the Swedish pages", async () => {
    plaintext.legacy = [{ id: "old-1", content: "en gammal rad", author: publicUser(B), sentAt: "2026-12-01T10:00:00.000Z" }];
    await setUp("alice");
    await setUp("bob");
    const alice = await mount("alice", { lang: "sv" });
    await settle(() => !!document.querySelector("[data-legacy-list]"), "the legacy list");
    expect(document.querySelector("[data-legacy-list]")!.textContent).toContain(dictionary.sv.direct.legacyTitle);
    expect(dictionary.sv.direct.legacyTitle).toMatch(/inte krypterade/);
    await alice.unmount();
  });

  it("shows no legacy list for a conversation with none", async () => {
    await setUp("alice");
    await setUp("bob");
    const alice = await mount("alice");
    await settle(() => !!composer(), "the composer");
    expect(document.querySelector("[data-legacy-list]")).toBeNull();
    await alice.unmount();
  });
});

describe("the identity screens are reachable from the page", () => {
  it("asks a new device of a person to be approved on a device they already use", async () => {
    await setUp("alice");
    await setUp("bob");

    // The first device is open on the page; a second browser of Alice's asks to be added
    const first = await mount("alice", { active: false });
    await settle(() => !!document.querySelector(".direct-encryption"), "the first device's page");
    const second = await mount("alice", { browser: "alice-phone", active: false });
    who = "alice";
    await settle(() => /Ask a device I already use/.test(text()), "the new device's screen");
    await click(button("Ask a device I already use"));
    await settle(() => !!document.querySelector(".e2ee-digits code"), "the code");
    const code = document.querySelector(".e2ee-digits code")!.textContent!;

    // On the first device the person types the code under Encryption
    const approve = first.container.querySelector<HTMLInputElement>(".direct-encryption input[type=text]")!;
    await settle(() => /1 device is waiting/.test(first.container.textContent ?? ""), "the waiting request on the first device");
    await typeInto(approve, code);
    await click([...first.container.querySelectorAll("button")].find((b) => b.textContent === dictionary.en.e2ee.approveButton));
    await settle(() => /The device was added/.test(first.container.textContent ?? ""), "the approval");
    // The new device is told on its stream and becomes ready: no identity screen is left on it
    await settle(() => !second.container.querySelector(".e2ee-new-device"), "the new device ready");
    expect(db.current.tables.e2eeDevice.rows.filter((d) => d.userId === A.id && !d.revokedAt)).toHaveLength(2);
    await second.unmount();
    await first.unmount();
  });

  it("removes a lost device from the list under Encryption, and the server refuses it from then on", async () => {
    await setUp("alice");
    await setUp("bob");
    // the phone: a second device, certified by the first, and in the conversation
    const first = await mount("alice");
    await settle(() => !!composer(), "the composer");
    const phone = await engineFor("alice", browsers.set("alice-phone", newBrowser()).get("alice-phone")!);
    await phone.open();
    const { code } = await phone.requestEnrolment();
    await typeInto(document.querySelector<HTMLInputElement>(".direct-encryption input[type=text]")!, code);
    await click(button(dictionary.en.e2ee.approveButton));
    await settle(() => /The device was added/.test(text()), "the approval");
    await phone.completeEnrolment();
    const phoneId = (await phone.open()).deviceId;
    const groupId = db.current.tables.e2eeDirect.rows[0].groupId;
    await first.unmount();

    // the page opened again adds the phone to the conversation
    const again = await mount("alice");
    await settle(() => db.current.tables.e2eeGroupMember.rows.some((r) => r.groupId === groupId && r.deviceId === phoneId), "the phone in the conversation");
    await phone.joinWelcomesNow();
    await settle(() => !!document.querySelector("[data-device-list] li"), "the list of devices");
    const rows = () => [...document.querySelectorAll("[data-device-list] li")];
    await settle(() => rows().length === 2, "both devices");
    // this device has no button: it cannot remove itself
    const mine = rows().find((li) => li.textContent?.includes(dictionary.en.e2ee.devicesThis))!;
    expect(mine.querySelector("button")).toBeNull();
    const other = rows().find((li) => li !== mine)!;
    expect(other.textContent).toContain(phoneId.slice(0, 8));
    // one click asks, and nothing is removed until it is confirmed
    await click(other.querySelector("button"));
    expect(db.current.tables.e2eeDevice.rows.find((d) => d.id === phoneId).revokedAt).toBeNull();
    await click(button(dictionary.en.e2ee.devicesConfirm));
    await settle(() => rows().length === 1, "the phone gone from the list");
    expect(text()).toContain(dictionary.en.e2ee.devicesRemoved);

    expect(db.current.tables.e2eeDevice.rows.find((d) => d.id === phoneId).revokedAt).toBeInstanceOf(Date);
    await settle(() => !db.current.tables.e2eeGroupMember.rows.some((r) => r.deviceId === phoneId), "the phone out of every group");
    const asPhone = await routeFetch("alice")(`/api/e2ee/groups/${groupId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost" },
      body: JSON.stringify({ deviceId: phoneId, epoch: Number(db.current.tables.e2eeGroup.rows.find((g) => g.id === groupId).epoch), clientId: webcrypto.randomUUID(), ciphertext: "AAAA" }),
    });
    expect(asPhone.status).toBe(403);
    expect((await phone.open()).state).toBe("removed");
    await again.unmount();
  });

  it("warns, with both safety numbers, when the other person's key has changed, and goes on once it is accepted", async () => {
    await setUp("alice");
    await setUp("bob");
    const first = await mount("alice");
    await settle(() => !!composer(), "the composer");
    await send("before the change, 2c47-needle");
    await settle(() => /2c47-needle/.test(document.querySelector(".chat-feed")?.textContent ?? ""), "the message");
    await first.unmount();

    // Bob loses everything and starts over: the log is valid and names a new identity
    browsers.set("bob", newBrowser());
    const fresh = await engineFor("bob", browsers.get("bob")!);
    expect((await fresh.open()).state).toBe("enrol");
    await fresh.beginSetup();
    await fresh.completeSetup({ acknowledged: true });

    const alice = await mount("alice");
    await settle(() => !!document.querySelector(".e2ee-warning-box"), "the warning");
    const warning = document.querySelector(".e2ee-warning-box")!;
    expect(warning.textContent).toContain(dictionary.en.e2ee.contactChangedTitle(B.name));
    expect(warning.querySelectorAll("code")).toHaveLength(2);
    // the composer is closed while the warning stands
    expect(composer()).toBeNull();
    await click(button(dictionary.en.e2ee.contactAccept));
    await settle(() => !document.querySelector(".e2ee-warning-box"), "the warning gone after accepting");
    await alice.unmount();
  });

  it("asks for the comparison of the safety number in the first conversation, and not again once it is put off", async () => {
    await setUp("alice");
    await setUp("bob");
    const alice = await mount("alice");
    // Without a click: the number, the code to scan and the first-conversation lead are on screen beside a composer that works
    await settle(() => !!document.querySelector(".e2ee-safety"), "the safety number");
    expect(document.querySelector(".e2ee-safety code")?.textContent).toMatch(/^(\d{5} ?){12}$/);
    expect(document.querySelector(".e2ee-safety .factor-qr svg")).not.toBeNull();
    expect(document.querySelector(".e2ee-safety .settings-lead")?.textContent).toBe(dictionary.en.e2ee.safetyFirstLead(B.name));
    expect(button(dictionary.en.e2ee.safetyMarkVerified)).toBeTruthy();
    // The region that holds the compare step is the roomy one, so its buttons are not left below a small scrolling box
    expect(document.querySelector(".direct-sealed-top-room .e2ee-safety")).not.toBeNull();
    await settle(() => !!composer(), "the composer, not blocked by the ask");
    await click(button(dictionary.en.e2ee.safetyLater));
    await settle(() => !document.querySelector(".e2ee-safety"), "the number put away");
    await alice.unmount();

    // A reload does not ask again for the same key; the button still opens it
    const again = await mount("alice");
    await settle(() => !!composer() && !!button(dictionary.en.direct.safetyButton), "the reopened conversation");
    expect(document.querySelector(".e2ee-safety")).toBeNull();
    await click(button(dictionary.en.direct.safetyButton));
    await settle(() => !!document.querySelector(".e2ee-safety"), "the safety number from the button");
    expect(document.querySelector(".e2ee-safety .settings-lead")?.textContent).toBe(dictionary.en.e2ee.safetyLead);
    await again.unmount();
  });

  it("asks in Swedish too, and does not ask again after the numbers were compared", async () => {
    await setUp("alice");
    await setUp("bob");
    const alice = await mount("alice", { lang: "sv" });
    await settle(() => !!document.querySelector(".e2ee-safety"), "the safety number");
    expect(document.querySelector(".e2ee-safety .settings-lead")?.textContent).toBe(dictionary.sv.e2ee.safetyFirstLead(B.name));
    expect(dictionary.sv.e2ee.safetyFirstLead(B.name)).toMatch(/första konversation/);
    await click(button(dictionary.sv.e2ee.safetyMarkVerified));
    await settle(() => document.querySelector(".e2ee-safety [role=status]")?.textContent === dictionary.sv.e2ee.safetyVerified, "the verified note");
    await alice.unmount();

    const again = await mount("alice", { lang: "sv" });
    await settle(() => !!composer() && !!button(dictionary.sv.direct.safetyButton), "the reopened conversation");
    expect(document.querySelector(".e2ee-safety")).toBeNull();
    await again.unmount();
  });

  it("holds the conversation at a changed key until it is acknowledged, and asks for the comparison again for the new key", async () => {
    await setUp("alice");
    await setUp("bob");
    const first = await mount("alice");
    await settle(() => !!composer(), "the composer");
    await click(button(dictionary.en.e2ee.safetyMarkVerified));
    await settle(() => !!document.querySelector(".e2ee-safety [role=status]"), "the first key verified");
    await first.unmount();

    const bobStartsOver = async () => {
      browsers.set("bob", newBrowser());
      const fresh = await engineFor("bob", browsers.get("bob")!);
      expect((await fresh.open()).state).toBe("enrol");
      await fresh.beginSetup();
      await fresh.completeSetup({ acknowledged: true });
    };
    await bobStartsOver();

    // The change: the old and the new number, the code of the new one, and no composer to send from
    const alice = await mount("alice");
    await settle(() => !!document.querySelector(".e2ee-warning-box"), "the warning");
    const warning = document.querySelector(".e2ee-warning-box")!;
    expect(warning.querySelectorAll("code")).toHaveLength(2);
    expect(warning.querySelector(".factor-qr svg")).not.toBeNull();
    expect(warning.textContent).toContain(dictionary.en.e2ee.contactCompare(B.name));
    expect(document.querySelector(".direct-sealed-top-room .e2ee-warning-box")).not.toBeNull();
    expect(composer()).toBeNull();
    const sealedBefore = db.current.tables.e2eeMessage.rows.length;

    // Acknowledged without comparing: the conversation opens, and the new key is put to the person to compare
    await click(button(dictionary.en.e2ee.contactAccept));
    await settle(() => !document.querySelector(".e2ee-warning-box") && !!composer(), "the composer after acknowledging");
    await settle(() => document.querySelector(".e2ee-safety .settings-lead")?.textContent === dictionary.en.e2ee.safetyFirstLead(B.name), "the new key put to the person");
    expect(document.querySelector(".e2ee-safety [role=status]")).toBeNull();
    expect(db.current.tables.e2eeMessage.rows.length).toBe(sealedBefore);
    await alice.unmount();

    // A second change, acknowledged after comparing: the new key is verified and nothing is asked again
    await bobStartsOver();
    const again = await mount("alice", { lang: "sv" });
    await settle(() => !!document.querySelector(".e2ee-warning-box"), "the second warning");
    expect(document.querySelector(".e2ee-warning-box h3")?.textContent).toBe(dictionary.sv.e2ee.contactChangedTitle(B.name));
    expect(composer()).toBeNull();
    await click(button(dictionary.sv.e2ee.contactAcceptVerified));
    await settle(() => !document.querySelector(".e2ee-warning-box") && !!composer(), "the composer after the match");
    expect(document.querySelector(".e2ee-safety")).toBeNull();
    await click(button(dictionary.sv.direct.safetyButton));
    await settle(() => document.querySelector(".e2ee-safety [role=status]")?.textContent === dictionary.sv.e2ee.safetyVerified, "the new key is verified");
    await again.unmount();
  });

  it("puts the warning in place of the composer when the key changes while the conversation is open", async () => {
    await setUp("alice");
    await setUp("bob");
    const alice = await mount("alice");
    await settle(() => !!composer(), "the composer");
    await send("while the key is the first one, 6d02-needle");
    await settle(() => /6d02-needle/.test(document.querySelector(".chat-feed")?.textContent ?? ""), "the message");

    browsers.set("bob", newBrowser());
    const fresh = await engineFor("bob", browsers.get("bob")!);
    await fresh.open();
    await fresh.beginSetup();
    await fresh.completeSetup({ acknowledged: true });

    await send("after the key changed, 0b77-needle");
    await settle(() => !!document.querySelector(".e2ee-warning-box"), "the warning");
    expect(composer()).toBeNull();
    expect(db.current.dump()).not.toContain("0b77-needle");
    await alice.unmount();
  });

  it("tells a person that the other has not set up encryption yet, and lets nothing be sent", async () => {
    await setUp("alice");
    const alice = await mount("alice");
    await settle(() => new RegExp(`${B.name} has not set up encryption yet`).test(text()), "the note");
    expect(composer()).toBeNull();
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(0);
    await alice.unmount();
  });
});


describe("the history of a person's own devices, from the Encryption block", () => {
  const feed = () => document.querySelector(".chat-feed")?.textContent ?? "";
  const s = dictionary.en.e2ee;

  /** Alice has a first device with one message in the conversation, and a second browser of hers is added through the screens. */
  async function aliceWithTwoScreens() {
    await setUp("alice");
    await setUp("bob");
    const writer = await mount("alice");
    await send("said before the phone, 8e51-needle");
    await settle(() => /8e51-needle/.test(feed()), "the message on the first device");
    await writer.unmount();

    const first = await mount("alice", { active: false });
    await settle(() => !!first.container.querySelector(".direct-encryption"), "the first device's page");
    const second = await mount("alice", { browser: "alice-phone", active: false });
    who = "alice";
    await settle(() => /Ask a device I already use/.test(text()), "the new device's screen");
    await click(button("Ask a device I already use"));
    await settle(() => !!second.container.querySelector(".e2ee-digits code"), "the code");
    const code = second.container.querySelector(".e2ee-digits code")!.textContent!;
    await settle(() => /1 device is waiting/.test(first.container.textContent ?? ""), "the waiting request");
    await typeInto(first.container.querySelector<HTMLInputElement>(".direct-encryption input[type=text]")!, code);
    await click([...first.container.querySelectorAll("button")].find((b) => b.textContent === s.approveButton));
    await settle(() => !second.container.querySelector(".e2ee-new-device"), "the new device ready");
    // The new device is ready once it is approved, but the first device adds it to its groups (its own and the conversation's) a moment
    // later, and asking for the history before that is refused. Wait until the server lists the new device in every group the first is in.
    const firstId = (await (await engineFor("alice", browsers.get("alice")!)).open()).deviceId;
    const phoneId = (await (await engineFor("alice", browsers.get("alice-phone")!)).open()).deviceId;
    const api = new E2eeApi(routeFetch("alice"));
    await settle(async () => {
      const ofFirst = (await api.groups(firstId)).map((g) => g.groupId);
      const ofPhone = new Set((await api.groups(phoneId)).map((g) => g.groupId));
      return ofFirst.length >= 2 && ofFirst.every((id) => ofPhone.has(id));
    }, "the new device added to the groups of the first");
    return { first, second };
  }
  const within = (screen: Screen, label: string) => [...screen.container.querySelectorAll("button")].find((b) => b.textContent === label);

  it("shows asked, waiting and taken in on the new device, and the request with the device's short id and what was sent on the approved one", async () => {
    const { first, second } = await aliceWithTwoScreens();
    // The Encryption block says where the code is typed
    expect(dictionary.en.e2ee.enrolCodeLead).toMatch(/Encryption block of the messages page/);
    expect(dictionary.en.e2ee.enrolCodeLead).not.toMatch(/Settings/);

    // Nothing is offered before it is asked for, on either device
    await settle(() => !!within(second, s.historyAsk), "the ask button on the new device");
    expect(first.container.querySelector("[data-history-requests]")).toBeNull();

    // Asked
    await click(within(second, s.historyAsk));
    await settle(() => (second.container.textContent ?? "").includes(s.historyAsked) || (second.container.textContent ?? "").includes(s.historyWaiting), "asked");
    expect(within(second, s.historyAsk)).toBeUndefined();

    // The approved device lists the request by the first 8 characters of the new device's id, and the time it asked
    await settle(() => !!first.container.querySelector("[data-history-requests] li"), "the open request on the first device");
    const deviceId = (await (await engineFor("alice", browsers.get("alice-phone")!)).open()).deviceId;
    const row = first.container.querySelector("[data-history-requests] li")!;
    expect(row.textContent).toContain(`Device ${deviceId.slice(0, 8)},`);
    expect(row.textContent).not.toContain(deviceId);
    expect(row.textContent).toMatch(/asked .*\d{2}:\d{2}/);

    // Waiting: the new device looked again and nothing had come
    await settle(() => (second.container.textContent ?? "").includes(s.historyWaiting), "waiting");

    // Approve: the device says how many conversations and messages went; the request is gone
    await click(within(first, s.historyApprove));
    await settle(() => (first.container.textContent ?? "").includes(s.historyApproved(1, 1)), "what was sent");
    expect(first.container.querySelector("[data-history-requests] li")).toBeNull();

    // Taken in: the new device took the bundle when it arrived, and says how much
    await settle(() => (second.container.textContent ?? "").includes(s.historyTaken(1, 1)), "taken in");
    expect(second.container.textContent).not.toContain(s.historyWaiting);
    await first.unmount();
    await second.unmount();

    // The conversation on the new device now reads what the first one said before it was added, and nothing of it is plaintext on the server
    const phone = await mount("alice", { browser: "alice-phone" });
    await settle(() => /8e51-needle/.test(feed()), "the old message on the new device");
    expect(db.current.dump()).not.toContain("8e51-needle");
    await phone.unmount();
  });

  it("says so in Swedish, and where the code is typed", async () => {
    expect(dictionary.sv.e2ee.enrolCodeLead).toMatch(/Kryptering/);
    expect(dictionary.sv.e2ee.enrolCodeLead).not.toMatch(/Inställningar/);
    expect(dictionary.sv.e2ee.historyTaken(2, 5)).toBe("Inläst: 2 konversationer och 5 meddelanden.");
    await setUp("alice");
    const screen = await mount("alice", { lang: "sv", active: false });
    await settle(() => !!within(screen, dictionary.sv.e2ee.historyAsk), "the Swedish ask button");
    await screen.unmount();
  });
});
