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
import { PHONE_QUERY } from "@/lib/panels";
import { PanelTrack } from "@/components/chat/Panels";
import DirectProvider from "@/components/direct/DirectProvider";
import EncryptedDirectWorkspace from "@/components/direct/EncryptedDirectWorkspace";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import type { ConversationSummary } from "@/lib/direct";
import { E2eeApi } from "@/lib/e2ee/api";
import { E2eeClient } from "@/lib/e2ee/client";
import { HttpFileTransport } from "@/lib/e2ee/dm-http";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { createHandler } from "@/lib/e2ee/handler";
import type { Reply, Request } from "@/lib/e2ee/rpc";
import { Vault } from "@/lib/e2ee/vault";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 120_000 });

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb>, blocked: false }));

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
    return !db.blocked && servers(a).some((s) => servers(b).includes(s));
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

/** The rest of the server, as far as the screens ask it: the list of conversations and the stored files. */
const plaintext = {
  requests: [] as string[],
  files: new Map<string, Uint8Array>(),
  sent: [] as string[],
  /** Set by a test: an upload waits for this before it is stored, as a big file on a slow line does. */
  storing: null as Promise<void> | null,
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
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const method = init?.method ?? "GET";
    if (url === `/api/conversations/${CONVERSATION}/attachments`) {
      // The rule of the route: the two share a server and neither blocked the other (attachment routes: e2ee-direct-files.test.ts)
      if (!mayWrite()) return json({ error: "You cannot message this person" }, 403);
      await plaintext.storing;
      const id = webcrypto.randomUUID();
      plaintext.files.set(id, new Uint8Array(init!.body as Uint8Array));
      return json({ attachment: { id, size: plaintext.files.get(id)!.length } }, 201);
    }
    const file = /^\/api\/attachments\/([^/?]+)(\/sent)?$/.exec(url);
    if (file && method === "GET") return plaintext.files.has(file[1]) ? new Response(plaintext.files.get(file[1]) as unknown as BodyInit) : json({ error: "Attachment not found" }, 404);
    if (file && method === "POST") return plaintext.sent.push(file[1]), json({ success: true });
    if (file && method === "DELETE") return plaintext.files.delete(file[1]), json({ success: true });
    if (url.startsWith("/api/conversations")) return json({ conversations: [listRow(person)], unreadTotal: 0 });
    return json({});
  };
}

/** Whether the two may write to each other now; a test ends it the way a block or a left server does. */
const mayWrite = () => db.current.tables.member.rows.filter((m) => m.userId === A.id || m.userId === B.id).length === 2;
const endWriting = () => {
  const rows = db.current.tables.member.rows;
  rows.splice(rows.findIndex((m) => m.userId === B.id), 1);
};

const listRow = (person: Who): ConversationSummary => {
  const other = person === "alice" ? B : A;
  return {
    id: CONVERSATION,
    other: publicUser(other),
    last: null,
    unread: 0,
    e2eeGroupId: null,
  };
};

/** Set by a test: a device that registers waits for this, as one on a slow connection does. */
let registration: Promise<void> | null = null;

async function engineFor(person: Who, browser: Browser): Promise<E2eeEngine> {
  return Engine.create({
    enabled: true,
    profile: people[person].id,
    Mls: await loadModule(),
    store: browser.store,
    vault: new Vault(browser.keys),
    locks: browser.locks,
    api: new E2eeApi(async (url, init) => {
      if (init?.method === "POST" && url === "/api/e2ee/devices") await registration;
      return routeFetch(person)(url, init);
    }),
    files: new HttpFileTransport(pageFetch(person) as never),
  });
}

/** The page's client over a device: what `E2eeClient.open` makes in a browser, with the worker in this thread. */
const openDevice = (person: Who, browser: Browser) => () => E2eeClient.open({ enabled: true, profile: people[person].id, createWorker: () => new InlineWorker(createHandler(() => engineFor(person, browser))) as unknown as Worker });

interface Screen {
  container: HTMLElement;
  unmount: () => Promise<void>;
}

/** The messages page for a person as the server draws it: the workspace under the providers, on that person's browser. */
async function mount(person: Who, options: { browser?: string; active?: boolean; canSend?: boolean; lang?: Lang; node?: ReactNode } = {}): Promise<Screen> {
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
  const active = options.active === false ? null : { id: CONVERSATION, other: publicUser(other), canSend: options.canSend ?? true };
  await act(async () =>
    root.render(
      <I18nProvider lang={options.lang ?? "en"}>
          <BlocksProvider initial={[]}>
            <DirectProvider>
              <E2eeProvider enabled profile={people[person].id} open={openDevice(person, browser)}>
                <PanelTrack className="server-chat-page has-panels direct-page" initial={active ? "chat" : "drawer"}>
                  <EncryptedDirectWorkspace viewer={publicUser(people[person])} initialConversations={[listRow(person)]} initialNow={new Date().toISOString()} active={active} />
                </PanelTrack>
              </E2eeProvider>
            </DirectProvider>
          </BlocksProvider>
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
  db.blocked = false;
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push({ id: "m1", userId: A.id, serverId: "s1", role: "OWNER" }, { id: "m2", userId: B.id, serverId: "s1", role: "GUEST" });
  const [one, two] = [A.id, B.id].sort();
  db.current.tables.conversation.rows.push({ id: CONVERSATION, userOneId: one, userTwoId: two });
  browsers.clear();
  registration = null;
  Object.assign(plaintext, { requests: [], files: new Map(), sent: [], storing: null });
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
    expect(document.querySelector(".composer-attach")).not.toBeNull();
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

  it("on a phone the list's page goes to the recovery key of a new person, and stays on the list once the device is ready", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === PHONE_QUERY, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
      return this.dataset.panel === "chat" ? 334 : 0;
    });
    const scrollTo = vi.fn();
    window.HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof HTMLElement.prototype.scrollTo;
    const toChat = () => scrollTo.mock.calls.some(([to]) => (to as ScrollToOptions)?.left === 334);

    const first = await mount("alice", { active: false });
    await settle(() => !!document.querySelector(".e2ee-recovery code"), "the recovery key");
    expect(toChat()).toBe(true);
    await first.unmount();

    await setUp("alice");
    scrollTo.mockClear();
    const again = await mount("alice", { active: false });
    await settle(() => !!document.querySelector(".direct-encryption"), "a ready device on the list");
    expect(toChat()).toBe(false);
    await again.unmount();
    vi.restoreAllMocks();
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

describe("replies, reactions and files in a direct conversation", () => {
  const chat = dictionary.en.chat;
  const feed = () => document.querySelector(".chat-feed")?.textContent ?? "";
  const rowWith = (needle: string) => [...document.querySelectorAll<HTMLElement>(".chat-feed [data-message-id]")].find((m) => m.querySelector(".message-content > :not(.message-quote)") && m.textContent?.includes(needle) && !m.querySelector(".message-quote-text")?.textContent?.includes(needle));
  /** Gives a message the focus, which shows its buttons, and presses one of them. */
  const press = async (needle: string, label: string) => {
    await act(async () => rowWith(needle)!.focus());
    await click(rowWith(needle)!.querySelector(`button[aria-label="${label}"]`));
  };
  const sent = (needle: string) => () => !!rowWith(needle)?.querySelector(".message-status-sent");
  const chips = () => [...document.querySelectorAll<HTMLButtonElement>(".chat-feed .reaction-chip")];
  const pick = async (...files: File[]) => {
    const input = document.querySelector<HTMLInputElement>("input.composer-file-input")!;
    await act(async () => {
      Object.defineProperty(input, "files", { value: files, configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  const uploaded = () => document.querySelectorAll(".composer-file.is-done").length;

  /** Both people set up, and Alice's page on the conversation with one message of hers in it. */
  async function aliceWrote(needle: string) {
    await setUp("alice");
    await setUp("bob");
    const alice = await mount("alice");
    await send(needle);
    await settle(sent(needle), "Alice's message, sent");
    return alice;
  }

  it("shows a reply with its quote, and a reaction added and taken back, on both people's screens", async () => {
    await (await aliceWrote("shall we meet, 1a2b-needle")).unmount();

    const bob = await mount("bob");
    await settle(() => !!rowWith("1a2b-needle") && !!composer(), "the message on Bob's screen");
    await press("1a2b-needle", chat.reply);
    expect(document.querySelector(".reply-bar")?.textContent).toContain(A.name);
    await send("yes at noon, 3c4d-needle");
    await settle(sent("3c4d-needle"), "Bob's reply, sent");
    expect(rowWith("3c4d-needle")!.querySelector(".message-quote-author")?.textContent).toBe(A.name);
    await press("1a2b-needle", chat.react);
    await click(document.querySelector(".emoji-picker-item"));
    const reacted = db.current.tables.e2eeMessage.rows.length;
    await settle(() => chips()[0]?.classList.contains("is-mine") && db.current.tables.e2eeMessage.rows.length >= reacted, "Bob's reaction");
    const emoji = chips()[0].querySelector(".reaction-emoji")!.textContent!;
    // What is on screen went out: another page of Bob's reads it back
    await settle(async () => {
      const device = await engineFor("bob", browsers.get("bob")!);
      await device.open();
      return (await device.dm.messages(CONVERSATION)).some((m) => m.reactions.length === 1);
    }, "the reaction kept on Bob's device");
    await bob.unmount();

    const alice = await mount("alice");
    await settle(() => chips().length === 1 && !!rowWith("3c4d-needle"), "the reply and the reaction on Alice's screen");
    const quote = rowWith("3c4d-needle")!.querySelector(".message-quote")!;
    expect(quote.textContent).toContain("shall we meet, 1a2b-needle");
    expect(quote.querySelector(".message-quote-author")?.textContent).toBe(A.name);
    expect(chips()[0].classList.contains("is-mine")).toBe(false);
    expect(document.querySelector(".reaction-tip")?.textContent).toBe(B.name);
    // Alice adds the same one, and takes it back
    await click(chips()[0]);
    await settle(() => chips()[0].classList.contains("is-mine") && chips()[0].textContent!.includes("2"), "both on the chip");
    await click(chips()[0]);
    await settle(() => !chips()[0].classList.contains("is-mine") && chips()[0].textContent!.includes("1"), "Bob's alone");
    await alice.unmount();

    // Bob takes his back, and it is gone for Alice
    const bobAgain = await mount("bob");
    await settle(() => chips().length === 1 && !!composer(), "his reaction after a reload");
    await click(chips()[0]);
    await settle(() => chips().length === 0, "the reaction gone from Bob's screen");
    await settle(async () => {
      const device = await engineFor("bob", browsers.get("bob")!);
      await device.open();
      return (await device.dm.messages(CONVERSATION)).every((m) => m.reactions.length === 0);
    }, "the reaction gone from Bob's device");
    await bobAgain.unmount();
    const last = await mount("alice");
    await settle(() => !!rowWith("1a2b-needle") && chips().length === 0, "the reaction gone from Alice's screen");
    await last.unmount();

    const dump = db.current.dump();
    for (const needle of ["1a2b-needle", "3c4d-needle", emoji]) expect(dump).not.toContain(needle);
  });

  it("stops quoting a message once it is deleted, and a reply begun before that goes without it", async () => {
    await (await aliceWrote("take this back, 5e6f-needle")).unmount();
    const device = await engineFor("bob", browsers.get("bob")!);
    await device.open();
    await device.dm.open(CONVERSATION, A.id);
    const [original] = (await device.dm.receive(CONVERSATION)).messages;
    await device.dm.send(CONVERSATION, { text: "about that, 7a8b-needle", replyTo: original.id });

    const alice = await mount("alice");
    await settle(() => !!rowWith("7a8b-needle") && !!composer(), "the reply");
    await press("5e6f-needle", chat.reply);
    expect(document.querySelector(".reply-bar")).not.toBeNull();
    await press("5e6f-needle", chat.delete);
    await click([...document.querySelectorAll(".message-confirm button")].find((b) => b.textContent === chat.delete));
    await settle(() => !feed().includes("5e6f-needle"), "the words gone, the quote's included");
    expect(rowWith("7a8b-needle")!.textContent).toContain(dictionary.en.direct.originalGone);
    expect(document.querySelector(".reply-bar")).toBeNull();
    await send("never mind, 9c0d-needle");
    await settle(sent("9c0d-needle"), "the message without a quote");
    await alice.unmount();

    const again = await mount("alice");
    await settle(() => !!rowWith("7a8b-needle"), "the conversation after a reload");
    expect(feed()).not.toContain("5e6f-needle");
    expect(rowWith("7a8b-needle")!.textContent).toContain(dictionary.en.direct.originalGone);
    await again.unmount();
  });

  it("sends a picture and another file as ciphertext, and the other person opens the same bytes", async () => {
    await (await aliceWrote("files next, 0f1e-needle")).unmount();
    const blobs: Blob[] = [];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn((blob: Blob) => (blobs.push(blob), `blob:test-${blobs.length}`)), revokeObjectURL: vi.fn() }));
    const picture = webcrypto.getRandomValues(new Uint8Array(3000));
    const notes = "the file's own words, 2d3c-needle";

    const alice = await mount("alice");
    await settle(() => !!composer(), "Alice's composer");
    await pick(new File([picture], "holiday-needle.png", { type: "image/png" }), new File([notes], "notes-needle.txt", { type: "text/plain" }));
    await settle(() => uploaded() === 2, "both files uploaded");
    expect(plaintext.sent).toEqual([]);
    await click(document.querySelector("button.message-send"));
    await settle(() => !!document.querySelector(".chat-feed .attachment-thumb") && /notes-needle/.test(feed()), "the files on the message");
    await settle(() => plaintext.sent.length === 2, "the files said to be sent");
    await alice.unmount();

    for (const stored of plaintext.files.values()) {
      const bytes = Buffer.from(stored);
      for (const needle of ["needle", "text/plain", "image/png"]) expect(bytes.includes(needle)).toBe(false);
      expect(bytes.includes(Buffer.from(picture.subarray(0, 32)))).toBe(false);
    }
    const dump = db.current.dump();
    for (const needle of ["holiday-needle", "notes-needle", "text/plain", "image/png"]) expect(dump).not.toContain(needle);

    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    blobs.length = 0;
    const bob = await mount("bob");
    await settle(() => !!document.querySelector<HTMLImageElement>(".chat-feed .attachment-thumb img")?.src.startsWith("blob:"), "the picture on Bob's screen");
    expect(blobs[0].type).toBe("image/png");
    expect(new Uint8Array(await blobs[0].arrayBuffer())).toEqual(picture);
    await act(async () => void document.querySelector(".chat-feed a.attachment-file")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    await settle(() => blobs.length > 1, "the opened file");
    expect(await blobs[1].text()).toBe(notes);
    // Not a picture, so it is saved and never drawn as what its sender called it
    expect(blobs[1].type).toBe("application/octet-stream");
    expect(clicked).toHaveBeenCalledTimes(1);
    clicked.mockRestore();
    await bob.unmount();

    // Deleting the message takes its files from the server
    const again = await mount("alice");
    await settle(() => /notes-needle/.test(feed()), "the files after a reload");
    await press("notes-needle", chat.delete);
    await click([...document.querySelectorAll(".message-confirm button")].find((b) => b.textContent === chat.delete));
    await settle(() => plaintext.files.size === 0, "the ciphertext deleted");
    await again.unmount();
  });

  it("deletes the ciphertext of a file taken out while it is on its way, and of one taken out before it is sent", async () => {
    const alice = await aliceWrote("cancel, 4b5a-needle");
    let store = () => {};
    plaintext.storing = new Promise((resolve) => (store = resolve));
    const asked = () => plaintext.requests.filter((r) => r.endsWith("/attachments")).length;
    await pick(new File(["one"], "one.txt", { type: "text/plain" }));
    await settle(() => asked() === 1, "the upload on its way");
    await click(document.querySelector(".composer-file-remove"));
    expect(document.querySelector(".composer-file")).toBeNull();
    store();
    await settle(() => plaintext.requests.some((r) => r.startsWith("DELETE /api/attachments/")), "the delete of what got there");
    expect(plaintext.files.size).toBe(0);

    await pick(new File(["two"], "two.txt", { type: "text/plain" }));
    await settle(() => uploaded() === 1, "the second file");
    await click(document.querySelector(".composer-file-remove"));
    await settle(() => plaintext.files.size === 0, "the second one deleted");
    expect(plaintext.sent).toEqual([]);
    await alice.unmount();
  });

  it("sends no message, reaction or file once the two may not write to each other, and says so in the person's language", async () => {
    await setUp("alice");
    await setUp("bob");
    const alice = await mount("alice", { lang: "sv" });
    const sv = dictionary.sv;
    const words = "Du kan inte skicka meddelanden till den här personen";
    await send("before the block, 6e7d-needle");
    await settle(sent("6e7d-needle"), "the first message");
    // A file is ready in the composer when the block comes
    await pick(new File(["ready"], "ready.txt", { type: "text/plain" }));
    await settle(() => uploaded() === 1, "the file that is ready");
    await settle(() => db.current.tables.e2eeMessage.rows.length > 0, "the stored message");
    endWriting();
    const stored = db.current.tables.e2eeMessage.rows.length;

    await pick(new File(["late"], "late.txt", { type: "text/plain" }));
    await settle(() => !!document.querySelector(".composer-file.is-error"), "the refused upload");
    expect(document.querySelector(".composer-file.is-error")!.textContent).toContain(words);
    expect(plaintext.files.size).toBe(1);

    await press("6e7d-needle", sv.chat.react);
    await click(document.querySelector(".emoji-picker-item"));
    await settle(() => vi.mocked(alert).mock.calls.length > 0, "the refused reaction");
    expect(alert).toHaveBeenCalledWith(words);
    await settle(() => chips().length === 0, "the reaction taken off the screen");

    await send("after the block, 8a9b-needle");
    await settle(() => !!rowWith("8a9b-needle")?.querySelector(".message-retry"), "the failed message");
    expect(rowWith("8a9b-needle")!.querySelector("[role=alert]")!.textContent).toContain(words);
    // Its file was never said to be sent: the other person cannot fetch it, and the server clears it away after a day
    expect(plaintext.sent).toEqual([]);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(stored);
    await alice.unmount();
  });

  it("still shows the conversation when its page is opened after the two stopped sharing a server", async () => {
    await setUp("alice");
    await setUp("bob");
    const alice = await mount("alice");
    await send("said while we shared a server, 2c4f-needle");
    await settle(sent("2c4f-needle"), "the first message");
    await alice.unmount();
    endWriting();

    const again = await mount("alice", { canSend: false });
    await settle(() => !!rowWith("2c4f-needle"), "the conversation, read again");
    expect(document.querySelector(".message-skeleton, .chat-skeleton")).toBeNull();
    expect(again.container.textContent).toContain(dictionary.en.direct.noSharedServer);
    expect(composer()).toBeNull();
    await again.unmount();
  });

  it("drops a message a block refused: the conversation can be read again, and the message does not go out when the block ends", async () => {
    await setUp("alice");
    await setUp("bob");
    const alice = await mount("alice");
    await send("before the block, 3b1a-needle");
    await settle(sent("3b1a-needle"), "the first message");
    db.blocked = true;
    await send("refused, 9d2e-needle");
    await settle(() => !!rowWith("9d2e-needle")?.querySelector(".message-retry"), "the refused message");
    expect(rowWith("9d2e-needle")!.querySelector("[role=alert]")!.textContent).toContain("You cannot message this person");
    await alice.unmount();

    const blocked = await mount("alice", { canSend: false });
    await settle(() => !!rowWith("3b1a-needle"), "the conversation, read during the block");
    await blocked.unmount();

    db.blocked = false;
    // The conversation's own group: the read markers go to the group of the person's own devices
    const inConversation = () => db.current.tables.e2eeMessage.rows.filter((m) => m.groupId === db.current.tables.e2eeDirect.rows[0].groupId);
    expect(inConversation()).toHaveLength(1);
    const after = await mount("alice");
    await settle(() => !!rowWith("3b1a-needle") && !!composer(), "the conversation, after the block");
    await send("after the block, 5f7c-needle");
    await settle(sent("5f7c-needle"), "the message after the block");
    // One more is stored, the new one: the refused message did not go out before it
    expect(inConversation()).toHaveLength(2);
    expect(rowWith("9d2e-needle")).toBeUndefined();
    await after.unmount();
  });

  it("uploads nothing and reacts to nothing when the other person's key has changed", async () => {
    const alice = await aliceWrote("the first key, 1c2d-needle");
    browsers.set("bob", newBrowser());
    const fresh = await engineFor("bob", browsers.get("bob")!);
    await fresh.open();
    await fresh.beginSetup();
    await fresh.completeSetup({ acknowledged: true });
    const stored = db.current.tables.e2eeMessage.rows.length;

    await pick(new File(["held"], "held.txt", { type: "text/plain" }));
    await settle(() => !!document.querySelector(".e2ee-warning-box"), "the warning, from a file alone");
    expect(composer()).toBeNull();
    expect(plaintext.files.size).toBe(0);
    expect(plaintext.requests.some((r) => r.endsWith("/attachments"))).toBe(false);
    // With the composer gone, no message offers a reply or a reaction
    await act(async () => rowWith("1c2d-needle")!.focus());
    expect(document.querySelector(`.chat-feed button[aria-label="${chat.react}"]`)).toBeNull();
    expect(document.querySelector(`.chat-feed button[aria-label="${chat.reply}"]`)).toBeNull();
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(stored);
    await alice.unmount();
  });

  it("holds a reaction at a key that changed under the open page", async () => {
    const alice = await aliceWrote("react to me, 3e4f-needle");
    browsers.set("bob", newBrowser());
    const fresh = await engineFor("bob", browsers.get("bob")!);
    await fresh.open();
    await fresh.beginSetup();
    await fresh.completeSetup({ acknowledged: true });
    const stored = db.current.tables.e2eeMessage.rows.length;
    await press("3e4f-needle", chat.react);
    await click(document.querySelector(".emoji-picker-item"));
    await settle(() => !!document.querySelector(".e2ee-warning-box"), "the warning");
    expect(alert).toHaveBeenCalledWith(dictionary.en.e2ee.contactChangedTitle(B.name));
    expect(chips()).toHaveLength(0);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(stored);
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
    // The block is folded: its own line says it
    expect(first.container.querySelector(".direct-encryption-summary")?.textContent).toContain("1 device is waiting");
    await typeInto(approve, code);
    await click([...first.container.querySelectorAll("button")].find((b) => b.textContent === dictionary.en.e2ee.approveButton));
    await settle(() => /The device was added/.test(first.container.textContent ?? ""), "the approval");
    await settle(() => first.container.querySelector(".direct-encryption-summary")?.textContent === "Encryption", "the folded line without the count");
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
    // Without a click: one line that asks for the comparison, beside a composer that works; the digits never stand in front of the messages
    await settle(() => !!document.querySelector(".e2ee-safety"), "the ask");
    expect(document.querySelector(".e2ee-safety .settings-lead")?.textContent).toBe(dictionary.en.e2ee.safetyFirstLead(B.name));
    expect(document.querySelector(".e2ee-safety code")).toBeNull();
    expect(button(dictionary.en.e2ee.safetyMarkVerified)).toBeFalsy();
    await click(button(dictionary.en.e2ee.safetyCompare));
    expect(document.querySelector(".e2ee-safety code")?.textContent).toMatch(/^(\d{5} ?){12}$/);
    expect(document.querySelector(".e2ee-safety .factor-qr svg")).not.toBeNull();
    expect(document.querySelector(".e2ee-safety .settings-lead")?.textContent).toBe(dictionary.en.e2ee.safetyLead);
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
    await click(button(dictionary.sv.e2ee.safetyCompare));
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
    await click(button(dictionary.en.e2ee.safetyCompare));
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

  /**
   * Alice has a first device with one message in the conversation, and a second browser of hers is added through the screens. With
   * `late` the new device registers only after the first one has looked for it and found nothing to add.
   */
  async function aliceWithTwoScreens({ late = false } = {}) {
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
    let register = () => {};
    if (late) registration = new Promise((resolve) => (register = resolve));
    const listed = () => plaintext.requests.filter((r) => r === "GET /api/conversations").length;
    const before = listed();
    await click([...first.container.querySelectorAll("button")].find((b) => b.textContent === s.approveButton));
    if (late) {
      // The first device reads its list again once it has looked for devices to add
      await settle(() => listed() > before, "the first device's look for the new one");
      expect(db.current.tables.e2eeDevice.rows.filter((d) => d.userId === A.id)).toHaveLength(1);
      register();
    }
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

  it("adds a new device that was slow to register to the groups of the first, with no page opened again", async () => {
    // Reaching the end is the proof: the last step waits until the new device is in every group the first one is in
    const { first, second } = await aliceWithTwoScreens({ late: true });
    await first.unmount();
    await second.unmount();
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
