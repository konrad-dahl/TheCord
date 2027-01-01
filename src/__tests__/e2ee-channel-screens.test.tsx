// The channel pages through the mounted screens, with the encryption switch on: two members of a server (an owner and a guest) each
// have a device, open a channel, and send, reply, edit, delete, react and attach a file in the composer and the list; every
// message is read on the other person's device, and search, mentions and unread come from the decrypted text on the device. The
// device is the real one (the wasm engine behind the page's own `E2eeClient`, the worker stood in for by a function call) and the
// server is the real /api/e2ee routes on an in-memory database; only the session, the channel list and the file store are stood
// in for. The screens are what the channel page mounts: EncryptedServerWorkspace under E2eeProvider, DirectProvider (its stream is
// the real event bus the routes publish to) and BlocksProvider.
import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { call, people, session, type Who } from "./e2ee-helpers";
import { loadModule, newBrowser, provision, type Browser, approve, openApproved } from "./e2ee-browser-fakes";
import { routeFetch } from "./e2ee-route-fetch";
import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import { PanelTrack } from "@/components/chat/Panels";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import DirectProvider from "@/components/direct/DirectProvider";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, translateError, type Lang } from "@/i18n/dictionary";
import { PRIVATE_CHANNEL_CLOSED, PRIVATE_CHANNELS_UNAVAILABLE } from "@/lib/private-channel-block";
import RemovalWatch from "@/components/e2ee/RemovalWatch";
import { missedJoins } from "@/lib/e2ee-server/missed-joins";
import { ApiError, E2eeApi } from "@/lib/e2ee/api";
import { E2eeClient } from "@/lib/e2ee/client";
import { HttpFileTransport } from "@/lib/e2ee/dm-http";
import { E2eeEngine as Engine, type E2eeEngine } from "@/lib/e2ee/engine";
import { createHandler } from "@/lib/e2ee/handler";
import { ServerPeople } from "@/lib/e2ee/people";
import type { Reply, Request } from "@/lib/e2ee/rpc";
import { Vault } from "@/lib/e2ee/vault";
import { publishToUsers, subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
import { POST as restartRoute } from "@/app/api/servers/[id]/e2ee/restart/route";
import type { RealtimeChannel } from "@/lib/realtime/bus";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 120_000 });

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));
const router = vi.hoisted(() => ({ push: () => undefined, replace: () => undefined }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/servers/s1/general" }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

const A = people.alice;
const B = people.bob;
const S = "s1";
const GENERAL = "11111111-aaaa-4111-8111-111111111111";
const RANDOM = "22222222-aaaa-4222-8222-222222222222";
const publicUser = (p: { id: string; name: string }) => ({ id: p.id, name: p.name, avatarId: null });
const channel = (id: string, name: string, position: number): RealtimeChannel => ({ id, name, position, topic: null, isPrivate: false, kind: "TEXT", serverId: S, createdAt: "2026-12-14T09:00:00.000Z" });
const CHANNELS = [channel(GENERAL, "general", 0), channel(RANDOM, "random", 1)];
const NAMES: Record<string, string> = { [GENERAL]: "general", [RANDOM]: "random" };
const SECRET = "33333333-aaaa-4333-8333-333333333333";
/** A private channel, which only the lists of its readers hold. */
const SECRET_CHANNEL: RealtimeChannel = { ...channel(SECRET, "secret", 2), isPrivate: true };

// ---- what stands in for the browser ----

/** The Worker the page's client talks to, run in this thread over the real handler. */
class InlineWorker {
  onmessage: ((event: MessageEvent<Reply>) => void) | null = null;
  constructor(private handle: (request: Request) => Promise<Reply>) {}
  /** Milliseconds a device call takes to come back, by method: a real worker is never as quick as a function call. */
  static slow: Record<string, number> = {};
  /** The device calls on their way, of every page. */
  static busy = 0;
  postMessage(request: Request) {
    const lag = InlineWorker.slow[request.method] ?? 0;
    InlineWorker.busy++;
    void (lag ? new Promise((r) => setTimeout(r, lag)).then(() => this.handle(request)) : this.handle(request)).then((reply) =>
      setTimeout(() => {
        InlineWorker.busy--;
        this.onmessage?.({ data: reply } as MessageEvent<Reply>);
      }, 0),
    );
  }
  terminate() {}
}

/** The person's stream: the real event bus the routes publish to (the server's own stream carries no message, and only opens). */
class BusEventSource {
  static CLOSED = 2;
  static user: string | null = null;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Array<(message: { data: string }) => void>>();
  private stop = () => {};
  constructor(readonly url: string) {
    if (url.startsWith("/api/me/stream")) {
      this.stop = subscribeUser(BusEventSource.user!, (event: DirectEvent) => {
        for (const listener of this.listeners.get(event.type) ?? []) listener({ data: JSON.stringify(event) });
      });
    }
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

/** The rest of the server, as far as the screens ask it: lists and files. */
const plaintext = {
  requests: [] as string[],
  files: new Map<string, Uint8Array>(),
  sent: [] as string[],
  /** The channels the server lists, per person: what each of them may read. */
  lists: {} as Partial<Record<Who, RealtimeChannel[]>>,
  /** The members of the server, as it lists them. */
  crew: [] as { user: ReturnType<typeof publicUser>; role: "OWNER" | "MODERATOR" | "GUEST" }[],
};

let who: Who = "alice";
const browsers = new Map<string, Browser>();
const mounted: { root: Root; container: HTMLDivElement }[] = [];

/** One `fetch` for the page: the e2ee routes are the real ones, as the person whose screen is on. */
function pageFetch(person: Who) {
  const e2ee = routeFetch(person);
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    plaintext.requests.push(`${method} ${url}`);
    if (url.startsWith("/api/e2ee")) return e2ee(url, init as never);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url === `/api/servers/${S}/channels`) return json({ channels: plaintext.lists[person] ?? CHANNELS });
    if (url === `/api/servers/${S}/members`) return json({ members: plaintext.crew });
    if (url === `/api/servers/${S}/voice`) return json({ participants: [] });
    const upload = /^\/api\/servers\/[^/]+\/channels\/([^/?]+)\/attachments$/.exec(url);
    if (upload && method === "POST") {
      const id = crypto.randomUUID();
      plaintext.files.set(id, new Uint8Array(init!.body as Uint8Array));
      return json({ attachment: { id } }, 201);
    }
    const file = /^\/api\/attachments\/([^/?]+)(\/sent)?$/.exec(url);
    if (file && method === "GET") return new Response(plaintext.files.get(file[1]) as unknown as BodyInit, { status: 200 });
    if (file && file[2] && method === "POST") return plaintext.sent.push(file[1]), json({ ok: true });
    if (file && method === "DELETE") return plaintext.files.delete(file[1]), json({ ok: true });
    return json({});
  };
}

async function engineFor(person: Who, browser: Browser): Promise<E2eeEngine> {
  return Engine.create({
    enabled: true,
    profile: people[person].id,
    Mls: await loadModule(),
    store: browser.store,
    vault: new Vault(browser.keys),
    locks: browser.locks,
    api: new E2eeApi(routeFetch(person)),
    files: new HttpFileTransport(pageFetch(person) as never),
  });
}

/** The page's client over a device: what `E2eeClient.open` makes in a browser, with the worker in this thread. */
const openDevice = (person: Who, browser: Browser) => () =>
  E2eeClient.open({ enabled: true, profile: people[person].id, createWorker: () => new InlineWorker(createHandler(() => engineFor(person, browser))) as unknown as Worker });

interface Screen {
  container: HTMLElement;
  unmount: () => Promise<void>;
}

/** The channel page for a person as the server draws it: the workspace under the providers, on that person's browser. */
async function mount(person: Who, options: { channel?: string; lang?: Lang; list?: RealtimeChannel[] } = {}): Promise<Screen> {
  who = person;
  BusEventSource.user = people[person].id;
  if (!browsers.has(person)) browsers.set(person, newBrowser());
  const browser = browsers.get(person)!;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  const me = publicUser(people[person]);
  await act(async () =>
    root.render(
      <I18nProvider lang={options.lang ?? "en"}>
          <BlocksProvider initial={[]}>
            <DirectProvider>
              <E2eeProvider enabled profile={people[person].id} open={openDevice(person, browser)}>
                <PresenceProvider>
                  <PanelTrack className="server-chat-page has-panels" initial="chat">
                    <EncryptedServerWorkspace
                      key={options.channel ?? GENERAL}
                      serverId={S}
                      header={<h1>Crew</h1>}
                      initialChannels={options.list ?? plaintext.lists[person] ?? CHANNELS}
                      channelId={options.channel ?? GENERAL}
                      currentMember={{ id: `member-${person}`, role: plaintext.crew.find((m) => m.user.id === me.id)!.role, user: me }}
                      isRestricted={false}
                      initialMembers={plaintext.crew.map((m) => m.user)}
                      initialRoles={Object.fromEntries(plaintext.crew.map((m) => [m.user.id, m.role]))}
                      initialUnread={{}}
                    />
                  </PanelTrack>
                </PresenceProvider>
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

/** Lets what the page started finish: the worker, the routes, the stream. */
async function settle(until: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (until()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
  }
  throw new Error(`Never reached: ${what}\n${document.body.textContent}`);
}
const text = () => document.body.textContent ?? "";
/** Every message in the list has left the composer for the group (none is still being sent). */
const allSent = () => document.querySelectorAll(".chat-feed [data-message-id]").length > 0 && !document.querySelector(".chat-feed .message-status:not(.message-status-sent), .chat-feed .message-retry");
/** The words of the messages themselves, their quotes left out (a quote keeps the words as they were sent). */
const ownWords = (match: string) => [...document.querySelectorAll<HTMLElement>(".chat-feed [data-message-id]")].filter((m) => m.textContent?.includes(match)).map((m) => m.textContent ?? "");
const feed = () => document.querySelector(".chat-feed")?.textContent ?? "";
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
/** Puts the focus on a message, which shows its action buttons. */
const focusMessage = async (match: string) => {
  const item = [...document.querySelectorAll<HTMLElement>(".chat-feed [data-message-id]")].find((m) => m.textContent?.includes(match));
  if (!item) throw new Error(`no message with ${match}\n${feed()}`);
  await act(async () => item.focus());
  return item;
};
const action = (label: string) => document.querySelector(`.chat-feed button[aria-label="${label}"]`);
const channelRow = (name: string) => [...document.querySelectorAll(".channel-column li")].find((li) => li.querySelector(".channel-name")?.textContent === name);

/** Until the device has had nothing to do for a while: the stand-in worker goes on after its page is closed, a real one does not. */
async function idle() {
  let still = 0;
  await settle(() => (still = InlineWorker.busy === 0 ? still + 1 : 0) >= 20, "the device to be idle");
}

/** Each person's first device, made the way a screen leaves it (the identity is set up, the device is ready). */
async function provisionBoth() {
  for (const person of ["alice", "bob"] as const) {
    browsers.set(person, newBrowser());
    await provision(await engineFor(person, browsers.get(person)!));
  }
  // Alice, the owner, has let Bob in: the press itself is tested in letting-in.test.tsx
  await openApproved(await engineFor("alice", browsers.get("alice")!), S, [A.id, B.id]);
}

beforeEach(() => {
  // jsdom has no Web Crypto of its own; the device wants the real one
  vi.stubGlobal("crypto", webcrypto);
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  db.current.tables.member.rows.push({ id: "m1", userId: A.id, serverId: S, role: "OWNER" }, { id: "m2", userId: B.id, serverId: S, role: "GUEST" });
  db.current.tables.channel.rows.push({ id: GENERAL, serverId: S, name: "general", isPrivate: false }, { id: RANDOM, serverId: S, name: "random", isPrivate: false });
  browsers.clear();
  localStorage.clear();
  plaintext.requests = [];
  plaintext.files.clear();
  plaintext.sent = [];
  plaintext.lists = {};
  plaintext.crew = [
    { user: publicUser(A), role: "OWNER" },
    { user: publicUser(B), role: "GUEST" },
  ];
  vi.stubGlobal("EventSource", BusEventSource);
  vi.stubGlobal("alert", vi.fn());
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => pageFetch(who)(input, init));
  window.HTMLElement.prototype.scrollTo = vi.fn();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("two members use a channel through the mounted screens", () => {
  it("sets the first device up on the identity screen in the chat panel, then the channel is open to write in", async () => {
    browsers.set("alice", newBrowser());
    const screen = await mount("alice");
    await settle(() => !!document.querySelector(".e2ee-recovery code"), "the recovery key");
    // the channel list is there while the chat panel asks for the identity
    expect(channelRow("general")).toBeTruthy();
    expect(composer()).toBeNull();
    await click(document.querySelector(".e2ee-ack input"));
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Finish set-up")));
    await settle(() => !!composer(), "the composer once the device is ready");
    expect(text()).toContain(dictionary.en.sealedChannels.note);
    await screen.unmount();
  });

  it("sends, replies, edits, deletes and reacts, and the other member reads each on their own device, while the database holds ciphertext only", async () => {
    await provisionBoth();
    const alice = await mount("alice");
    await send("hello team, the secret is 7f3a-needle");
    await settle(() => /7f3a-needle/.test(feed()) && allSent(), "Alice's own message, sent");
    // Who can read it is said where the conversation begins
    expect(document.querySelector(".message-list-start")?.textContent).toBe(dictionary.en.sealedChannels.note);
    await alice.unmount();

    // Bob opens the channel on his own device: the welcome is taken, Alice's message is read and shown under her name
    const bob = await mount("bob");
    await settle(() => /7f3a-needle/.test(feed()), "Alice's message on Bob's screen");
    expect(feed()).toContain(A.name);
    // Bob replies to it
    const original = await focusMessage("7f3a-needle");
    await click(original.querySelector(`button[aria-label="${dictionary.en.chat.reply}"]`));
    await send("a reply from Bob, 91c2-needle");
    await settle(() => /91c2-needle/.test(feed()) && allSent(), "Bob's reply, sent");
    expect(document.querySelector(".chat-feed")!.textContent).toContain("hello team");
    // Bob reacts to Alice's message through the picker
    await focusMessage("7f3a-needle");
    await click(action(dictionary.en.chat.react));
    await click(document.querySelector(".emoji-picker-item"));
    await settle(() => !!document.querySelector(".chat-feed .reaction-chip.is-mine"), "Bob's reaction");
    await bob.unmount();

    // Alice, on a new page, reads the reply, its quote and the reaction, then edits and deletes her message
    const again = await mount("alice");
    await settle(() => /91c2-needle/.test(feed()), "Bob's reply on Alice's screen");
    expect(document.querySelector(".chat-feed .reaction-chip")).not.toBeNull();
    await focusMessage("7f3a-needle");
    await click(action(dictionary.en.chat.edit));
    await typeInto(document.querySelector<HTMLTextAreaElement>(".message-edit-textarea")!, "hello team, fixed c9a1-needle");
    await click([...document.querySelectorAll("button")].find((b) => b.textContent === dictionary.en.chat.save));
    await settle(() => ownWords("c9a1-needle").length === 1, "the edited text");
    expect(ownWords("7f3a-needle").every((words) => words.includes("a reply from Bob"))).toBe(true);
    await again.unmount();

    const bobAgain = await mount("bob");
    await settle(() => /c9a1-needle/.test(feed()), "the edit on Bob's screen");
    expect(ownWords("c9a1-needle").join("")).not.toContain("7f3a-needle");
    await bobAgain.unmount();

    const last = await mount("alice");
    await settle(() => /c9a1-needle/.test(feed()), "the message after a reload");
    await focusMessage("c9a1-needle");
    await click(action(dictionary.en.chat.delete));
    await click([...document.querySelectorAll(".message-confirm button")].find((b) => b.textContent === dictionary.en.chat.delete));
    await settle(() => !/c9a1-needle/.test(feed()), "the message gone from Alice's list");
    await last.unmount();
    const bobLast = await mount("bob");
    await settle(() => /91c2-needle/.test(feed()) && !/c9a1-needle/.test(feed()), "the message gone from Bob's list");
    await bobLast.unmount();

    // The database holds ciphertext rows and not a word of any of it, and no plaintext route carried a message, edit, reaction or search
    const dump = db.current.dump();
    for (const needle of ["7f3a-needle", "91c2-needle", "c9a1-needle", "hello team", "a reply from Bob"]) expect(dump).not.toContain(needle);
    for (const row of db.current.tables.e2eeMessage.rows) expect(Buffer.isBuffer(row.ciphertext) || row.ciphertext instanceof Uint8Array).toBe(true);
    const wrote = plaintext.requests.filter((r) => /^(POST|PATCH|PUT|DELETE) \/api\/servers\/[^/]+\/channels\/[^/]+\/messages/.test(r));
    expect(wrote).toEqual([]);
    expect(plaintext.requests.filter((r) => /\/api\/servers\/[^/]+\/(unread|channels\/[^/]+\/(read|pins)|search)/.test(r))).toEqual([]);
  });

  it("reads a message that arrives while the screen is open, from the stream's content-free event", async () => {
    await provisionBoth();
    const alice = await mount("alice");
    await settle(() => !!composer(), "Alice's composer");
    // Bob's device (no screen) needs the group first: Alice's device made it and added his; he writes into it and Alice's stream says so
    const bob = await engineFor("bob", browsers.get("bob")!);
    await bob.open();
    await bob.channels.open(S);
    await bob.channels.send(S, GENERAL, { text: "pushed while you watch, 55d0-needle" });
    await settle(() => /55d0-needle/.test(feed()), "the live message on Alice's screen");
    expect(db.current.dump()).not.toContain("55d0-needle");
    await alice.unmount();
  });

  it("attaches a file that travels as ciphertext and opens on the other member's device", async () => {
    await provisionBoth();
    const alice = await mount("alice");
    await settle(() => !!composer(), "Alice's composer");
    const secret = "the file's own words, 3d0e-needle";
    const input = document.querySelector<HTMLInputElement>("input.composer-file-input")!;
    const file = new File([secret], "notes.txt", { type: "text/plain" });
    await act(async () => {
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle(() => !!document.querySelector(".composer-file, [class*=composer-file-]") && plaintext.files.size === 1, "the encrypted upload");
    await settle(() => !document.querySelector("button.message-send")?.hasAttribute("disabled"), "the send button");
    await send("with a file");
    await settle(() => /notes\.txt/.test(feed()) && allSent(), "the file on the message, sent");
    await alice.unmount();

    // The server holds bytes it cannot read: not the words, not the name
    const [stored] = [...plaintext.files.values()];
    expect(Buffer.from(stored).toString("latin1")).not.toContain("3d0e-needle");
    expect(Buffer.from(stored).toString("latin1")).not.toContain("notes.txt");
    expect(db.current.dump()).not.toContain("notes.txt");
    expect(plaintext.sent).toHaveLength(1);

    // Bob opens it: the device fetches the ciphertext and opens it, and the download carries the words
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => (blobs.push(blob), `blob:test-${blobs.length}`));
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const bob = await mount("bob");
    await settle(() => /notes\.txt/.test(feed()), "the file on Bob's screen");
    // (a dispatched event, since `click()` on an anchor is what the page itself calls to save the file, and it is stood in for here)
    await act(async () => void document.querySelector(".chat-feed a.attachment-file")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    await settle(() => blobs.length > 0 || !!document.querySelector("[data-failed]"), "the opened file");
    expect(document.querySelector("[data-failed]"), text()).toBeNull();
    expect(await blobs[0].text()).toBe(secret);
    // not a picture, so it is only a download and never an inline type
    expect(blobs[0].type).toBe("application/octet-stream");
    expect(clicked).toHaveBeenCalled();
    clicked.mockRestore();
    await bob.unmount();
  });
});

describe("a departure that has not been committed", () => {
  const C = people.carol;

  /** The server's group with all three in it, and then Carol gone from the server: her device is still in the group. */
  async function carolLeaves() {
    await provisionBoth();
    browsers.set("carol", newBrowser());
    db.current.tables.member.rows.push({ id: "m3", userId: C.id, serverId: S, role: "GUEST" });
    const devices = { alice: await engineFor("alice", browsers.get("alice")!), bob: await engineFor("bob", browsers.get("bob")!), carol: await engineFor("carol", browsers.get("carol")!) };
    await provision(devices.carol);
    await devices.alice.open();
    await openApproved(devices.alice, S, [A.id, B.id, C.id]);
    for (const device of [devices.bob, devices.carol]) {
      await device.open();
      await device.channels.open(S);
    }
    db.current.tables.member.rows = db.current.tables.member.rows.filter((m) => m.userId !== C.id);
  }
  const serverGroup = () => db.current.tables.e2eeGroup.rows.find((g) => g.serverId === S)!.id as string;
  const inGroup = () => db.current.tables.e2eeGroupMember.rows.filter((r) => r.groupId === serverGroup()).map((r) => r.userId).sort();

  it.each(["en", "sv"] as const)("holds a message the group would not take the commit for, says that it waits, and shows it sent once it has gone (%s)", async (lang) => {
    await carolLeaves();
    const refused = vi.spyOn(E2eeApi.prototype, "postCommit").mockRejectedValue(new ApiError(429, { error: "Too many" }, "POST commits"));
    const bob = await mount("bob", { lang });
    await send("is anyone there, 4ab2-needle");
    await settle(() => !!document.querySelector(".chat-feed .message-waiting"), "the message marked as waiting");
    expect(document.querySelector(".message-waiting")!.textContent).toBe(dictionary[lang].sealedChannels.waitingToSend);
    expect(document.querySelector(".chat-feed .message-status-sent")).toBeNull();
    // It can be neither edited nor deleted before it has gone: there is nothing on the server to change
    await focusMessage("4ab2-needle");
    expect(document.querySelector(".chat-feed .message-actions")).toBeNull();
    // Only who was let in has been said to the group
    const setUp = db.current.tables.e2eeMessage.rows.length;
    await bob.unmount();

    // A new page still says so
    const again = await mount("bob", { lang });
    await settle(() => !!document.querySelector(".chat-feed .message-waiting"), "the waiting message after a reload");
    expect(feed()).toContain("4ab2-needle");
    await again.unmount();

    refused.mockRestore();
    const later = await mount("bob", { lang });
    await settle(() => /4ab2-needle/.test(feed()) && !document.querySelector(".message-waiting") && allSent(), "the message, sent");
    expect(ownWords("4ab2-needle")).toHaveLength(1);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(setUp + 1);
    expect(inGroup()).toEqual([A.id, B.id]);
    await later.unmount();
  });

  it("is committed by the watch every page carries, when an owner's page is told of it", async () => {
    await carolLeaves();
    BusEventSource.user = A.id;
    who = "alice";
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    const opened = vi.fn(openDevice("alice", browsers.get("alice")!));
    await act(async () =>
      root.render(
        <DirectProvider>
          <RemovalWatch profile={A.id} open={opened} />
        </DirectProvider>,
      ),
    );
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    // No device is opened until there is something to do
    expect(opened).not.toHaveBeenCalled();
    expect(inGroup()).toEqual([A.id, B.id, C.id]);
    await act(async () => void publishToUsers([A.id], { type: "e2ee.removal", groupId: serverGroup() }));
    await settle(() => inGroup().length === 2, "the departed device out of the group");
    expect(inGroup()).toEqual([A.id, B.id]);
    expect(opened).toHaveBeenCalledTimes(1);
  });
});

describe("a device that asks into a server while the owner is on another page", () => {
  const serverGroup = () => db.current.tables.e2eeGroup.rows.find((g) => g.serverId === S)!.id as string;
  const inGroup = () => db.current.tables.e2eeGroupMember.rows.filter((r) => r.groupId === serverGroup()).map((r) => r.userId).sort();

  /** A page of the owner's that is not the server's: only the watch every page carries. */
  async function ownerElsewhere() {
    BusEventSource.user = A.id;
    who = "alice";
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    await act(async () =>
      root.render(
        <DirectProvider>
          <RemovalWatch profile={A.id} open={openDevice("alice", browsers.get("alice")!)} />
        </DirectProvider>,
      ),
    );
    await act(async () => new Promise((r) => setTimeout(r, 50)));
  }

  it("is let in by the watch when it is the owner's own new device", async () => {
    browsers.set("alice", newBrowser());
    const first = await engineFor("alice", browsers.get("alice")!);
    await provision(first);
    await openApproved(first, S, [A.id]);
    const second = await engineFor("alice", newBrowser());
    await second.open();
    const { code } = await second.requestEnrolment();
    await first.approveEnrolment(code);
    await second.completeEnrolment();
    await ownerElsewhere();
    expect((await second.channels.open(S)).joined).toBe(false);
    await settle(() => inGroup().length === 2, "the owner's second device in the group");
    expect(inGroup()).toEqual([A.id, A.id]);
    expect((await second.channels.open(S)).joined).toBe(true);
  });

  it("tells the owner on the new device what opens the page, with the restart to hand, and the first device's page says that one waits", async () => {
    const old = newBrowser();
    browsers.set("alice", old);
    const first = await engineFor("alice", old);
    await provision(first);
    await openApproved(first, S, [A.id]);
    const fresh = newBrowser();
    const second = await engineFor("alice", fresh);
    await second.open();
    const { code } = await second.requestEnrolment();

    const page = await mount("alice");
    await settle(() => !!document.querySelector("[data-device-waiting]"), "the line about the waiting device");
    expect(document.querySelector("[data-device-waiting]")!.textContent).toContain(dictionary.en.e2ee.approveElsewhere);
    expect(document.querySelector("[data-device-waiting] a")!.getAttribute("href")).toBe("/en/messages#encryption");
    await act(async () => void (await first.approveEnrolment(code)));
    await settle(() => !document.querySelector("[data-device-waiting]"), "the line gone once it was answered");
    await page.unmount();
    await second.completeEnrolment();

    browsers.set("alice", fresh);
    const waiting = await mount("alice");
    await settle(() => text().includes(dictionary.en.sealedChannels.joiningAdmin), "what opens the page");
    expect(text()).toContain(dictionary.en.sealedChannels.joiningAlone);
    expect(document.querySelector('.chat-state a[href$="/settings#restart-heading"]')).toBeTruthy();
    await waiting.unmount();
  });

  /** Another device of the owner's, certified by the first. */
  async function another(first: E2eeEngine) {
    const engine = await engineFor("alice", newBrowser());
    await engine.open();
    const { code } = await engine.requestEnrolment();
    await first.approveEnrolment(code);
    await engine.completeEnrolment();
    return engine;
  }

  it("is let in also when it asked before any page was open: the stream tells it again as it opens, and only to who can act", async () => {
    browsers.set("alice", newBrowser());
    const first = await engineFor("alice", browsers.get("alice")!);
    await provision(first);
    await openApproved(first, S, [A.id]);
    browsers.set("bob", newBrowser());
    const bob = await engineFor("bob", browsers.get("bob")!);
    await provision(bob);
    expect((await bob.channels.open(S)).joined).toBe(false);
    // Somebody nobody has let in is no reason to wake a page
    expect(await missedJoins(A.id)).toEqual([]);

    const second = await another(first);
    expect((await second.channels.open(S)).joined).toBe(false);
    const missed = await missedJoins(A.id);
    expect(missed).toEqual([{ type: "e2ee.join.requested", groupId: serverGroup() }]);
    expect(await missedJoins(B.id)).toEqual([]);
    await ownerElsewhere();
    await act(async () => publishToUsers([A.id], missed[0]));
    await settle(() => inGroup().length === 2, "the owner's second device in the group");
    expect(inGroup()).toEqual([A.id, A.id]);
    expect(await missedJoins(A.id)).toEqual([]);
  });

  it("stays out when nobody has let its person in", async () => {
    browsers.set("alice", newBrowser());
    const first = await engineFor("alice", browsers.get("alice")!);
    await provision(first);
    await openApproved(first, S, [A.id]);
    browsers.set("bob", newBrowser());
    const bob = await engineFor("bob", browsers.get("bob")!);
    await provision(bob);
    await ownerElsewhere();
    const asked = vi.spyOn(E2eeApi.prototype, "pendingJoins");
    expect((await bob.channels.open(S)).joined).toBe(false);
    await settle(() => asked.mock.calls.length > 0, "the watch looking at who asks");
    await act(async () => new Promise((r) => setTimeout(r, 300)));
    expect(inGroup()).toEqual([A.id]);
    asked.mockRestore();
  });
});

describe("search, mentions and unread from the decrypted text", () => {
  it("counts a mention in another channel in the channel list, clears it when the channel is read, and searches the decrypted text on the device", async () => {
    await provisionBoth();
    // Alice opens the server and writes in #general; then her device (no screen) writes a mention of Bob in #random
    const alice = await mount("alice");
    await send("plain line in general, the word is quokka");
    await settle(() => /quokka/.test(feed()) && allSent(), "Alice's message");
    const aliceDevice = await engineFor("alice", browsers.get("alice")!);
    await aliceDevice.open();
    await aliceDevice.channels.send(S, RANDOM, { text: `look at this <@${B.id}> it is about the okapi` });
    await alice.unmount();

    // Bob's page opens #general: #random shows the mention count, counted from the decrypted token and not by the server
    const bob = await mount("bob");
    await settle(() => /quokka/.test(feed()), "the message on Bob's screen");
    await settle(() => !!channelRow("random")?.querySelector(".mention-badge"), "the mention count on #random");
    expect(channelRow("random")!.querySelector(".mention-badge")!.textContent).toBe("1");
    expect(channelRow("general")!.querySelector(".mention-badge")).toBeNull();

    // Search runs on the device: a word of the decrypted text finds the message in the other channel, marked, and opens its channel
    const field = document.querySelector<HTMLInputElement>("input.search-input")!;
    await typeInto(field, "okap");
    await settle(() => !!document.querySelector(".search-hit"), "the search hit");
    const hit = document.querySelector(".search-hit")!;
    expect(hit.textContent).toContain("random");
    expect(hit.querySelector("mark")?.textContent).toBe("okapi");
    expect(document.querySelector("[data-search-note]")?.textContent).toBe(dictionary.en.sealedChannels.searchNote);
    // a word that is in no message finds nothing
    await typeInto(field, "zebra");
    await settle(() => /No messages|No results|nothing/i.test(document.querySelector(".search-status")?.textContent ?? ""), "the empty result");
    expect(plaintext.requests.filter((r) => /\/search/.test(r))).toEqual([]);
    await bob.unmount();

    // Opening #random reads it: the mention count goes
    const inRandom = await mount("bob", { channel: RANDOM });
    await settle(() => /okapi/.test(feed()), "the mention in #random");
    expect(feed()).toContain("@Bertil Karlsson");
    expect(document.querySelector(".message-mentions-you")).not.toBeNull();
    await settle(() => !channelRow("random")?.querySelector(".mention-badge"), "the mention count cleared by reading");
    await inRandom.unmount();
    // and the next page of the same person still counts nothing there: the read marker was sent to their own devices
    const again = await mount("bob");
    await settle(() => /quokka/.test(feed()), "the channel after a reload");
    expect(channelRow("random")?.querySelector(".mention-badge")).toBeNull();
    await again.unmount();
    expect(db.current.dump()).not.toContain("okapi");
  });

  it("keeps a channel read when the page is left the moment its count clears", async () => {
    await provisionBoth();
    const aliceDevice = await engineFor("alice", browsers.get("alice")!);
    await aliceDevice.open();
    await openApproved(aliceDevice, S, [A.id, B.id]);
    await aliceDevice.channels.send(S, GENERAL, { text: "first line, the word is quokka" });
    await aliceDevice.channels.send(S, RANDOM, { text: `look at this <@${B.id}> it is about the okapi` });

    // Bob counts the mention from #general, then opens #random: the count must never be gone before it has been counted
    const first = await mount("bob");
    await settle(() => /quokka/.test(feed()), "the message on Bob's screen");
    expect(channelRow("random")!.querySelector(".mention-badge")?.textContent).toBe("1");
    await first.unmount();
    // Every change of the page is looked at as it lands: the first time the message is on show, its channel still has its count
    InlineWorker.slow = { "channels.unread": 150 };
    const seen: (string | undefined)[] = [];
    const watch = new MutationObserver(() => {
      if (/okapi/.test(feed())) seen.push(channelRow("random")?.querySelector(".mention-badge")?.textContent ?? undefined);
    });
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    const inRandom = await mount("bob", { channel: RANDOM });
    await settle(() => /okapi/.test(feed()), "the mention in #random");
    await settle(() => !channelRow("random")?.querySelector(".mention-badge"), "the mention count cleared by reading");
    watch.disconnect();
    InlineWorker.slow = {};
    expect(seen[0]).toBe("1");
    // Left at once: no pause for the read to settle on its own
    await inRandom.unmount();
    const reloaded = await mount("bob");
    await settle(() => /quokka/.test(feed()), "the channel after a reload");
    expect(channelRow("random")?.querySelector(".mention-badge")).toBeNull();
    await reloaded.unmount();
  });

  it("keeps the read marker of a page that is hidden before its moment is up", async () => {
    await provisionBoth();
    const aliceDevice = await engineFor("alice", browsers.get("alice")!);
    await aliceDevice.open();
    await openApproved(aliceDevice, S, [A.id, B.id]);
    await aliceDevice.channels.send(S, GENERAL, { text: "first line, the word is quokka" });
    await aliceDevice.channels.send(S, RANDOM, { text: `look at this <@${B.id}> it is about the okapi` });
    const inRandom = await mount("bob", { channel: RANDOM });
    await settle(() => /okapi/.test(feed()), "the mention in #random");
    // The page is left before the debounce is up
    await act(async () => window.dispatchEvent(new Event("pagehide")));
    await settle(() => !channelRow("random")?.querySelector(".mention-badge"), "the mention count cleared by the flush");
    await inRandom.unmount();
    const reloaded = await mount("bob");
    await settle(() => /quokka/.test(feed()), "the channel after a reload");
    expect(channelRow("random")?.querySelector(".mention-badge")).toBeNull();
    await reloaded.unmount();
  });
});

describe("a member whose device is not in the group yet", () => {
  it("is told so, can write nothing, and reads once an owner's device has added it", async () => {
    // Bob has set up his device; Alice has not opened the server yet, so no group exists and a guest may not make it
    browsers.set("bob", newBrowser());
    await provision(await engineFor("bob", browsers.get("bob")!));
    const bob = await mount("bob");
    await settle(() => text().includes(dictionary.en.sealedChannels.waitingForAdmin), "the note that an admin has to open the server first");
    expect(composer()).toBeNull();
    await bob.unmount();
    expect(db.current.tables.e2eeGroup.rows).toHaveLength(0);
  });

  it("opens by itself when an owner's device adds this one, with no message sent and no reload", async () => {
    // Alice's device makes the server's group before Bob has a device; Bob's page then asks into it and holds the note
    browsers.set("alice", newBrowser());
    const aliceDevice = await engineFor("alice", browsers.get("alice")!);
    await provision(aliceDevice);
    await openApproved(aliceDevice, S, [A.id, B.id]);
    // Nothing is said to the group either: it is the word of the addition alone that opens the page
    vi.spyOn(aliceDevice.people, "tell").mockResolvedValue();
    browsers.set("bob", newBrowser());
    await provision(await engineFor("bob", browsers.get("bob")!));
    const bob = await mount("bob");
    await settle(() => text().includes(dictionary.en.sealedChannels.joining), "the note that this device has not been added yet");
    expect(composer()).toBeNull();

    // the owner's device admits him (the page does this on e2ee.join.requested); nothing is posted
    await approve(aliceDevice, await aliceDevice.channels.groupOf(S), B.id);
    expect((await aliceDevice.channels.admit(S)).added).toHaveLength(1);
    await settle(() => !!composer(), "the composer, opened by the stream");
    expect(text()).not.toContain(dictionary.en.sealedChannels.joining);
    expect(db.current.tables.e2eeMessage.rows).toHaveLength(0);
    await bob.unmount();
  });
});

describe("a server whose owner restarts its group", () => {
  const restart = async () => {
    const groupId = db.current.tables.e2eeGroup.rows.find((g) => g.serverId === S && g.closedAt === null)!.id;
    db.current.tables.server.rows.push({ id: S, ownerId: A.id, isRestricted: false });
    const answer = await call(restartRoute, "alice", { url: `http://localhost/api/servers/${S}/e2ee/restart`, method: "POST", params: { id: S }, headers: { origin: "http://localhost" }, body: JSON.stringify({ acknowledged: true, groupId }) });
    expect(answer.status).toBe(200);
  };

  it("moves an open owner's page to a new group by itself, keeps the history and says what happened", async () => {
    await provisionBoth();
    const screen = await mount("alice");
    await send("kept through the restart");
    await settle(() => /kept through the restart/.test(feed()) && allSent(), "the message, sent");
    await act(restart);

    await settle(() => !!document.querySelector("[data-restart-note]") && !!composer() && /kept through the restart/.test(feed()), "the new group, the history and the note");
    expect(db.current.tables.e2eeGroup.rows.filter((g) => g.serverId === S && g.closedAt === null)).toHaveLength(1);
    await send("written in the new group");
    await settle(() => /written in the new group/.test(feed()) && allSent(), "a message in the new group");
    expect(feed().indexOf("kept through")).toBeLessThan(feed().indexOf("written in the new"));

    // Once read, the note stays away, here and after a reload
    await click([...document.querySelectorAll("button")].find((b) => b.textContent === dictionary.en.sealedChannels.restartedDismiss));
    expect(document.querySelector("[data-restart-note]")).toBeNull();
    await screen.unmount();
    const again = await mount("alice");
    await settle(() => !!composer() && /written in the new group/.test(feed()), "the page again");
    expect(document.querySelector("[data-restart-note]")).toBeNull();
    await again.unmount();
  });

  it.each(["en", "sv"] as const)("tells a member whose page is open, who reads again once an owner's device has added them (%s)", async (lang) => {
    await provisionBoth();
    const aliceDevice = await engineFor("alice", browsers.get("alice")!);
    await openApproved(aliceDevice, S, [A.id, B.id]);
    const bob = await mount("bob", { lang });
    await settle(() => !!composer(), "Bob's composer");
    await aliceDevice.channels.send(S, GENERAL, { text: "before the restart" });
    await settle(() => /before the restart/.test(feed()), "the message on Bob's page");
    await act(restart);

    await settle(() => text().includes(dictionary[lang].sealedChannels.waitingForAdmin) || text().includes(dictionary[lang].sealedChannels.joining), "Bob's page behind the gate");
    expect(composer()).toBeNull();
    expect(document.querySelector("[data-restart-note]")).not.toBeNull();

    // Alice's device makes the new group, and it takes her press to have him in it
    await aliceDevice.channels.open(S, { members: [A.id, B.id] });
    const [shown] = await aliceDevice.people.waiting(S, { members: [A.id, B.id] });
    expect(shown).toMatchObject({ userId: B.id, before: true });
    await aliceDevice.people.approve(S, B.id, shown.key!);
    await aliceDevice.people.carryOut(S, B.id);
    await settle(() => !!composer() && /before the restart/.test(feed()), "Bob, added again, with his history");
    await aliceDevice.channels.send(S, GENERAL, { text: "after the restart" });
    await settle(() => /after the restart/.test(feed()), "a message of the new group");
    await bob.unmount();
  });
});

describe("a change to the server's group that the device refuses", () => {
  /** A commit of random bytes, posted by a device of the group: the server cannot read it, so it stores it. */
  const spoil = async (person: Who) => {
    const api = new E2eeApi(routeFetch(person));
    const { deviceId } = await (await engineFor(person, browsers.get(person)!)).whoami();
    const [{ groupId }] = await api.serverGroups(S);
    const { epoch } = await api.group(groupId);
    const commit = Buffer.from(crypto.getRandomValues(new Uint8Array(400))).toString("base64url");
    expect((await api.postCommit(groupId, { deviceId, epoch, commit, adds: [], removes: [] })).ok).toBe(true);
  };
  const note = () => document.querySelector("[data-refused-change]");

  it("is said to the owner with the restart to hand, keeps what was read, and is gone once the group is restarted", async () => {
    await provisionBoth();
    const alice = await mount("alice");
    await send("kept through the refusal");
    await settle(() => /kept through the refusal/.test(feed()) && allSent(), "the message, sent");
    await spoil("alice");
    expect(note()).toBeNull();

    // The next send finds the change
    await send("this one cannot go");
    await settle(() => !!note(), "the note");
    expect(note()!.textContent).toContain(dictionary.en.sealedChannels.refusedChange);
    expect(note()!.textContent).toContain(dictionary.en.sealedChannels.refusedOwner);
    expect(note()!.querySelector("a")!.getAttribute("href")).toBe(`/en/servers/${S}/settings#restart-heading`);
    expect(feed()).toContain("kept through the refusal");
    await idle();
    await alice.unmount();

    // And so does the page when it is opened again, with the history under it
    const back = await mount("alice");
    await settle(() => !!note() && /kept through the refusal/.test(feed()), "the note and the history on a new page");

    const [{ groupId }] = await new E2eeApi(routeFetch("alice")).serverGroups(S);
    db.current.tables.server.rows.push({ id: S, ownerId: A.id, isRestricted: false });
    await act(async () => {
      const answer = await call(restartRoute, "alice", { url: `http://localhost/api/servers/${S}/e2ee/restart`, method: "POST", params: { id: S }, headers: { origin: "http://localhost" }, body: JSON.stringify({ acknowledged: true, groupId }) });
      expect(answer.status).toBe(200);
    });
    await settle(() => !note() && !!document.querySelector("[data-restart-note]") && !!composer(), "the new group, and no note of a refusal");
    await send("after the restart");
    await settle(() => /after the restart/.test(feed()) && allSent(), "a message of the new group");
    await idle();
    await back.unmount();
  });

  it.each(["en", "sv"] as const)("tells a member who can restart it, and offers them no button (%s)", async (lang) => {
    await provisionBoth();
    const alice = await mount("alice");
    await settle(() => !!composer(), "Alice's composer");
    const bob = await mount("bob", { lang });
    await settle(() => bob.container.querySelector("textarea.message-input-field") !== null, "Bob, admitted");
    await idle();
    await alice.unmount();
    await bob.unmount();
    await spoil("alice");

    const back = await mount("bob", { lang });
    await settle(() => !!note(), "the note on Bob's page");
    expect(note()!.textContent).toContain(dictionary[lang].sealedChannels.refusedMember);
    expect(note()!.querySelector("a")).toBeNull();
    await idle();
    await back.unmount();
  });
});

describe(`${NAMES[GENERAL]} is not what the server holds`, () => {
  it("keeps every channel name, sender and text out of the rows the server stores", async () => {
    await provisionBoth();
    const alice = await mount("alice");
    await send("only the group can read this, 8b17-needle");
    await settle(() => /8b17-needle/.test(feed()) && allSent(), "the message, sent");
    await alice.unmount();
    const dump = db.current.dump();
    expect(dump).not.toContain("8b17-needle");
    expect(dump).not.toContain(A.name);
    expect(db.current.tables.e2eeMessage.rows.length).toBeGreaterThan(0);
  });
});

describe("somebody in the group whom the server leaves off its list", () => {
  it("is offered to nobody for approval, since there is no name to approve, and is said over the messages", async () => {
    await provisionBoth();
    const digits = "12345 12345 12345 12345";
    const stranger = { userId: "u-ghost", key: "key-ghost" };
    vi.spyOn(ServerPeople.prototype, "inside").mockResolvedValue({
      held: false,
      people: [{ userId: A.id, key: "key-a", devices: 1, state: "known", short: null }, ...[stranger, { userId: B.id, key: "key-b" }].map((p) => ({ ...p, devices: 1, state: "unapproved" as const, short: null }))],
    });
    vi.spyOn(ServerPeople.prototype, "waiting").mockResolvedValue([stranger, { userId: B.id, key: "key-b" }].map((p) => ({ ...p, kind: "inside" as const, short: digits, changed: false })));
    await mount("alice");
    await settle(() => !!document.querySelector(`[data-applicant="${B.id}"]`) && !!document.querySelector("[data-group-differs]"), "the member to approve, and the note");
    expect(document.querySelectorAll("[data-applicant]")).toHaveLength(1);
    expect(document.querySelector("[data-group-differs]")!.textContent).toContain(dictionary.en.groupPeople.unlisted(1));
    expect(document.querySelector("[data-group-differs]")!.textContent).toContain(dictionary.en.groupPeople.unlistedAdviceOwner);
  });
});

describe("letting people in, over the messages", () => {
  const C = people.carol;
  const seats = () => db.current.tables.e2eeGroupMember.rows.filter((m) => m.groupId === db.current.tables.e2eeGroup.rows.find((g) => g.serverId === S && !g.closedAt)?.id).map((m) => m.userId).sort();
  /** Carol is a member as well, with a device of her own. */
  async function withCarol(bobs: "GUEST" | "MODERATOR") {
    await provisionBoth();
    browsers.set("carol", newBrowser());
    await provision(await engineFor("carol", browsers.get("carol")!));
    db.current.tables.member.rows.push({ id: "m3", userId: C.id, serverId: S, role: "GUEST" });
    db.current.tables.member.rows.find((m) => m.userId === B.id)!.role = bobs;
    plaintext.crew = [plaintext.crew[0], { user: publicUser(B), role: bobs }, { user: publicUser(C), role: "GUEST" }];
    return engineFor("alice", browsers.get("alice")!);
  }

  it("has a moderator confirm the owner by their digits, and then carries out what the owner had approved", async () => {
    const alice = await withCarol("MODERATOR");
    const [asked] = await alice.people.waiting(S, { members: [C.id] });
    await alice.people.approve(S, C.id, asked.key!);
    await alice.people.tell(S, (await alice.groups())[0].groupId);
    await mount("bob");
    await settle(() => !!document.querySelector("[data-confirm-owner] .btn") && !!document.querySelector(`[data-people-to-let-in] [data-applicant="${C.id}"]`), "the owner to confirm, and Carol to let in");
    expect(document.querySelector("[data-confirm-owner] .identity-line code")!.textContent).toBe(await alice.people.mine());
    // The owner is asked about in one place, and not among those to let in
    expect(document.querySelectorAll(`[data-applicant="${A.id}"]`)).toHaveLength(1);
    expect(seats()).toEqual([A.id, B.id]);
    await click(document.querySelector("[data-confirm-owner] .btn"));
    await settle(() => !document.querySelector("[data-confirm-owner]") && !document.querySelector("[data-people-to-let-in]"), "both blocks to go");
    expect(seats()).toEqual([A.id, B.id, C.id].sort());
    await idle();
  });

  it("lets in the people an owner is shown after a restart one at a time, each with their digits", async () => {
    const alice = await withCarol("GUEST");
    await openApproved(alice, S, [A.id, B.id, C.id]);
    expect(seats()).toEqual([A.id, B.id, C.id].sort());
    db.current.tables.e2eeGroup.rows.find((g) => g.serverId === S)!.closedAt = new Date();
    await mount("alice");
    await settle(() => document.querySelectorAll("[data-people-to-let-in] .btn").length === 2, "a press for each");
    expect(seats()).toEqual([A.id]);
    expect(document.querySelector("[data-people-to-let-in]")!.textContent).toContain(dictionary.en.letIn.compare);
    await click(document.querySelector(`[data-people-to-let-in] [data-applicant="${B.id}"] .btn`));
    await settle(() => document.querySelectorAll("[data-people-to-let-in] .btn").length === 1, "Bob let in, and Carol left");
    expect(seats()).toEqual([A.id, B.id].sort());
    await click(document.querySelector(`[data-people-to-let-in] [data-applicant="${C.id}"] .btn`));
    await settle(() => !document.querySelector("[data-people-to-let-in]"), "nobody left to let in");
    expect(seats()).toEqual([A.id, B.id, C.id].sort());
    await idle();
  });
});

describe("a private channel on an encrypted server, while the server's group is the only one", () => {
  const WITH_SECRET = [...CHANNELS, SECRET_CHANNEL];
  const hits = () => [...document.querySelectorAll(".search-hit")].map((h) => h.textContent ?? "");
  /** Alice's screen makes the server's group; then her device, with no screen and so no block, writes what each test needs. */
  async function aliceWrites(messages: [string, string][]) {
    await provisionBoth();
    const alice = await mount("alice");
    await settle(() => !!composer(), "Alice's composer");
    await alice.unmount();
    const device = await engineFor("alice", browsers.get("alice")!);
    await device.open();
    for (const [channelId, words] of messages) await device.channels.send(S, channelId, { text: words });
    return device;
  }

  it("is never shown by the search of a person who may not read it", async () => {
    await aliceWrites([
      [GENERAL, "the quokka is in general"],
      [SECRET, "the okapi is a secret"],
    ]);
    const bob = await mount("bob");
    await settle(() => /quokka/.test(feed()), "the public message on Bob's screen");
    const field = document.querySelector<HTMLInputElement>("input.search-input")!;
    await typeInto(field, "quokka");
    await settle(() => hits().length === 1, "the public hit");
    await typeInto(field, "okapi");
    await settle(() => hits().length === 0 && text().includes(dictionary.en.search.none), "no hit for the private message");
    expect(text()).not.toContain("is a secret");
    await bob.unmount();
  });

  it.each(["en", "sv"] as const)("shows its readers why nothing is written there, in place of the composer (%s)", async (lang) => {
    await aliceWrites([[SECRET, "written before the block, 8b1e-needle"]]);
    plaintext.lists.alice = WITH_SECRET;
    const sentBefore = db.current.tables.e2eeMessage.rows.length;
    const alice = await mount("alice", { channel: SECRET, lang });
    await settle(() => /8b1e-needle/.test(feed()), "what the device already holds");
    expect(composer()).toBeNull();
    expect(text()).toContain(translateError(lang, PRIVATE_CHANNEL_CLOSED));
    const own = await focusMessage("8b1e-needle");
    expect(own.querySelector(`button[aria-label="${dictionary[lang].chat.reply}"]`)).toBeNull();
    expect(own.querySelector(`button[aria-label="${dictionary[lang].chat.react}"]`)).toBeNull();

    // An edit is a write: it is refused with the same words, and nothing reaches the group
    await click(action(dictionary[lang].chat.edit));
    await typeInto(document.querySelector<HTMLTextAreaElement>(".message-edit-textarea")!, "rewritten");
    await click([...document.querySelectorAll("button")].find((b) => b.textContent === dictionary[lang].chat.save));
    await settle(() => vi.mocked(alert).mock.calls.length > 0, "the refusal of the edit");
    expect(alert).toHaveBeenCalledWith(translateError(lang, PRIVATE_CHANNEL_CLOSED));
    expect(db.current.tables.e2eeMessage.rows.filter((r) => r.clientId)).toHaveLength(sentBefore);
    await alice.unmount();
  });

  it("takes nothing that arrives for it, and takes what arrives once it was made public, though the page's list is behind", async () => {
    const device = await aliceWrites([]);
    plaintext.lists.bob = WITH_SECRET;
    const bob = await mount("bob", { channel: SECRET });
    await settle(() => text().includes(PRIVATE_CHANNEL_CLOSED), "the note on Bob's screen");
    await device.channels.send(S, SECRET, { text: "sent by a build without the block, 1aa4-needle" });
    await device.channels.send(S, GENERAL, { text: "a line in the open, 7cc0-needle" });
    await settle(() => !!channelRow("general")?.querySelector(".unread-dot"), "the public line, taken in");
    expect(channelRow("secret")!.querySelector(".unread-dot")).toBeNull();
    expect(feed()).not.toContain("1aa4-needle");
    await idle();
    await bob.unmount();

    // The owner opens the channel to everyone while Bob is away; the page he comes back to was drawn from the old list
    await device.channels.send(S, SECRET, { text: "said after it was opened, 5e2f-needle" });
    plaintext.lists.bob = [...CHANNELS, { ...SECRET_CHANNEL, isPrivate: false }];
    const back = await mount("bob", { channel: SECRET, list: WITH_SECRET });
    await settle(() => /5e2f-needle/.test(feed()), "the message of the channel that is public now");
    expect(feed()).not.toContain("1aa4-needle");
    await back.unmount();
  });

  it("cannot be made on the owner's screen: the switch is off and says why", async () => {
    await provisionBoth();
    const alice = await mount("alice");
    await settle(() => !!composer(), "Alice's composer");
    await click(document.querySelector(`button[aria-label="${dictionary.en.channels.add}"]`));
    const toggle = document.querySelector<HTMLButtonElement>('.channel-form button[role="switch"]')!;
    expect(toggle.disabled).toBe(true);
    expect(document.getElementById(toggle.getAttribute("aria-describedby")!)!.textContent).toBe(PRIVATE_CHANNELS_UNAVAILABLE);
    await alice.unmount();
  });
});
