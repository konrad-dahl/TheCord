// The messages pages in the browser: the list of conversations, the Messages count in the header (live from the
// user stream), the Message button in the member list, and the conversation view, which is the channel chat's message
// list and composer. Both languages.
import { act, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ConversationList from "@/components/direct/ConversationList";
import DirectProvider from "@/components/direct/DirectProvider";
import DirectWorkspace from "@/components/direct/DirectWorkspace";
import HeaderNav from "@/components/HeaderNav";
import MembersList from "@/components/chat/MembersList";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { ConversationSummary } from "@/lib/direct";
import type { DirectEvent, DirectMessageWire } from "@/lib/realtime/direct";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/servers" }));

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static CLOSED = 2;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Array<(message: { data: string }) => void>>();
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (message: { data: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  emit(event: DirectEvent) {
    for (const listener of this.listeners.get(event.type) ?? []) listener({ data: JSON.stringify(event) });
  }
  static get latest() {
    return FakeEventSource.instances[FakeEventSource.instances.length - 1];
  }
}

const me = { id: "u-me", name: "Me" };
const wire = (id: string, minute: number, over: Partial<DirectMessageWire> = {}): DirectMessageWire => ({
  id,
  clientId: `client-${id}`,
  content: `message ${id}`,
  status: "SENT",
  sentAt: new Date(Date.UTC(2026, 11, 15, 10, minute)).toISOString(),
  sequence: 1,
  conversationId: "c1",
  createdAt: new Date(Date.UTC(2026, 11, 15, 10, minute)).toISOString(),
  editedAt: null,
  author: { id: "u-bob", name: "Bob" },
  ...over,
});
const summary = (id: string, name: string | null, text: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id,
  other: name ? { id: `u-${name.toLowerCase()}`, name } : null,
  last: { excerpt: text, sentAt: "2026-12-15T10:00:00.000Z", authorId: name ? `u-${name.toLowerCase()}` : null },
  unread: 0,
  ...over,
});

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

/** Render fresh state for each call: a new key remounts, so an earlier render's state does not leak into the next. */
let renders = 0;
const fresh = (node: ReactNode) => <Fragment key={++renders}>{node}</Fragment>;

const answer = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
  vi.clearAllMocks();
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("alert", vi.fn());
  window.HTMLElement.prototype.scrollTo = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("the list of conversations", () => {
  const show = (lang: Lang, conversations: ConversationSummary[], activeId: string | null = null) =>
    act(async () =>
      root.render(
        fresh(<I18nProvider lang={lang}>
          <ConversationList conversations={conversations} activeId={activeId} viewer={me} now={new Date("2026-12-15T10:05:00.000Z")} />
        </I18nProvider>),
      ),
    );
  const rows = () => [...container.querySelectorAll("a.direct-row")];

  it("shows the other person's name, the start of the last message, the time and a dot on an unread one", async () => {
    await show("en", [
      summary("c1", "Bob", "see you Thursday", { unread: 2 }),
      summary("c2", "Carla", "thanks", { last: { excerpt: "thanks", sentAt: "2026-12-15T09:00:00.000Z", authorId: "u-me" } }),
    ]);

    expect(rows().map((r) => r.querySelector(".direct-row-name")!.textContent)).toEqual(["Bob", "Carla"]);
    expect(rows()[0].querySelector(".direct-row-text")!.textContent).toBe("see you Thursday");
    expect(rows()[0].querySelector(".direct-row-time")!.textContent).toBe("5 min ago");
    expect(rows()[0].querySelector("[aria-label='Unread messages']")).not.toBeNull();
    expect(rows()[0].className).toContain("is-unread");
    // The viewer's own last message is marked, and a read conversation has no dot
    expect(rows()[1].querySelector(".direct-row-text")!.textContent).toBe("You: thanks");
    expect(rows()[1].querySelector(".unread-dot")).toBeNull();
  });

  it("links each conversation to its own address in the page's language", async () => {
    await show("en", [summary("c1", "Bob", "hi")]);
    expect(rows()[0].getAttribute("href")).toBe("/en/messages/c1");
    await show("sv", [summary("c1", "Bob", "hej")]);
    expect(rows()[0].getAttribute("href")).toBe("/meddelanden/c1");
  });

  it("shows no dot on the conversation that is open, and marks it as the current page", async () => {
    await show("en", [summary("c1", "Bob", "hi", { unread: 1 })], "c1");
    expect(rows()[0].querySelector(".unread-dot")).toBeNull();
    expect(rows()[0].getAttribute("aria-current")).toBe("page");
  });

  it("reads Deleted user for a person whose account is gone", async () => {
    await show("en", [summary("c1", null, "bye")]);
    expect(rows()[0].querySelector(".direct-row-name")!.textContent).toBe("Deleted user");
    await show("sv", [summary("c1", null, "hej då")]);
    expect(rows()[0].querySelector(".direct-row-name")!.textContent).toBe("Raderad användare");
  });

  it("says how to start a conversation when there is none, in each language", async () => {
    await show("en", []);
    expect(container.textContent).toContain("No conversations yet");
    await show("sv", []);
    expect(container.textContent).toContain("Inga konversationer än");
    expect(container.textContent).toContain("Meddelande");
  });
});

describe("the Messages entry in the header", () => {
  const show = (lang: Lang, unread: number | null) =>
    act(async () =>
      root.render(
        fresh(<I18nProvider lang={lang}>
          {unread === null ? (
            <HeaderNav />
          ) : (
            <DirectProvider initialUnread={unread}>
              <HeaderNav />
            </DirectProvider>
          )}
        </I18nProvider>),
      ),
    );
  const entry = () => [...container.querySelectorAll("a.header-nav-link")].find((a) => a.getAttribute("href")!.includes("messages") || a.getAttribute("href")!.includes("meddelanden"))!;

  it("links to the list in each language", async () => {
    await show("en", 0);
    expect(entry().getAttribute("href")).toBe("/en/messages");
    expect(entry().textContent).toBe("Messages");
    await show("sv", 0);
    expect(entry().getAttribute("href")).toBe("/meddelanden");
    expect(entry().textContent).toBe("Meddelanden");
  });

  it("carries the unread total, read aloud with the link, and none when everything is read", async () => {
    await show("en", 3);
    expect(entry().querySelector(".header-nav-count")!.textContent).toBe("3");
    expect(entry().getAttribute("aria-label")).toBe("Messages, 3 unread");
    await show("sv", 5);
    expect(entry().getAttribute("aria-label")).toBe("Meddelanden, 5 olästa");
    await show("en", 0);
    expect(entry().querySelector(".header-nav-count")).toBeNull();
    expect(entry().getAttribute("aria-label")).toBeNull();
  });

  it("caps a long count", async () => {
    await show("en", 250);
    expect(entry().querySelector(".header-nav-count")!.textContent).toBe("99+");
  });

  it("shows no count for a person without the live connection (before the terms are accepted)", async () => {
    await show("en", null);
    expect(entry().querySelector(".header-nav-count")).toBeNull();
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it("opens the one user stream and follows it: a message asks the server for the total, a read clears it", async () => {
    let total = 0;
    fetchMock.mockImplementation(() => answer({ total }));
    await show("en", 0);
    expect(FakeEventSource.instances.map((s) => s.url)).toEqual(["/api/me/stream"]);

    total = 2;
    await act(async () => FakeEventSource.latest.emit({ type: "dm.created", message: wire("m1", 1) }));
    expect(entry().querySelector(".header-nav-count")!.textContent).toBe("2");

    total = 0;
    await act(async () => FakeEventSource.latest.emit({ type: "dm.read", conversationId: "c1", lastReadAt: "2026-12-15T10:01:00.000Z" }));
    expect(entry().querySelector(".header-nav-count")).toBeNull();
  });

  it("asks for the total again each time the stream opens, so what came while it was down is counted", async () => {
    fetchMock.mockImplementation(() => answer({ total: 4 }));
    await show("en", 0);
    await act(async () => FakeEventSource.latest.open());
    expect(fetchMock).toHaveBeenCalledWith("/api/conversations/unread", expect.anything());
    expect(entry().querySelector(".header-nav-count")!.textContent).toBe("4");
  });

  it("closes the stream when the page goes", async () => {
    await show("en", 0);
    const stream = FakeEventSource.latest;
    act(() => root.render(<div />));
    expect(stream.readyState).toBe(FakeEventSource.CLOSED);
  });
});

describe("the Message button in the member list", () => {
  const members = [
    { id: "m1", role: "OWNER" as const, user: { id: "u-me", name: "Me" } },
    { id: "m2", role: "GUEST" as const, user: { id: "u-bob", name: "Bob" } },
  ];
  const show = (lang: Lang) =>
    act(async () =>
      root.render(
        fresh(<I18nProvider lang={lang}>
          <DebugProvider>
            <PresenceProvider>
              <MembersList members={members} currentUserId="u-me" currentUserRole="OWNER" serverId="s1" />
            </PresenceProvider>
          </DebugProvider>
        </I18nProvider>),
      ),
    );
  const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("button.member-message")];

  it("is on every member but oneself", async () => {
    await show("en");
    expect(buttons().map((b) => b.getAttribute("aria-label"))).toEqual(["Send Bob a direct message"]);
    await show("sv");
    expect(buttons().map((b) => b.getAttribute("aria-label"))).toEqual(["Skicka ett direktmeddelande till Bob"]);
  });

  it("opens the conversation and goes to its address in the page's language", async () => {
    fetchMock.mockImplementation(() => answer({ conversation: { id: "c9", other: { id: "u-bob", name: "Bob" } } }, 201));
    await show("en");
    await act(async () => buttons()[0].click());
    expect(fetchMock).toHaveBeenCalledWith("/api/conversations", expect.objectContaining({ method: "POST", body: JSON.stringify({ userId: "u-bob" }) }));
    expect(router.push).toHaveBeenCalledWith("/en/messages/c9");

    router.push.mockClear();
    await show("sv");
    await act(async () => buttons()[0].click());
    expect(router.push).toHaveBeenCalledWith("/meddelanden/c9");
  });

  it("says why when the server refuses, and stays on the page", async () => {
    fetchMock.mockImplementation(() => answer({ error: "You cannot message this person" }, 403));
    await show("sv");
    await act(async () => buttons()[0].click());
    expect(router.push).not.toHaveBeenCalled();
    expect(container.querySelector("[role='alert']")!.textContent).toBe("Du kan inte skicka meddelanden till den här personen");
  });
});

describe("the conversation", () => {
  const history: DirectMessageWire[] = [
    wire("m1", 1, { content: "Did you see **the draft**?" }),
    wire("m2", 2, { content: "Yes, and it looks `fine`", author: { id: "u-me", name: "Me" } }),
  ];

  /** The routes the workspace calls, over a small in-memory conversation. */
  const serve = (canSend = true, messages = history) => {
    fetchMock.mockImplementation((input: string, init?: RequestInit) => {
      if (input === "/api/conversations") return answer({ conversations: [summary("c1", "Bob", "Yes, and it looks `fine`")] });
      if (input === "/api/conversations/c1") return answer({ conversation: { id: "c1", other: { id: "u-bob", name: "Bob" }, canSend } });
      if (input === "/api/conversations/c1/messages" && init?.method === "POST") {
        const sent = JSON.parse(init.body as string);
        return answer(wire("m3", 3, { clientId: sent.clientId, content: sent.content, sequence: sent.sequence, author: { id: "u-me", name: "Me" } }), 201);
      }
      if (input === "/api/conversations/c1/messages") return answer({ messages });
      if (input === "/api/conversations/c1/read") return answer({ conversationId: "c1", lastReadAt: "2026-12-15T10:02:00.000Z" });
      if (input === "/api/conversations/unread") return answer({ total: 0 });
      return answer({ error: "unexpected " + input }, 500);
    });
  };

  const show = (lang: Lang, props: { canSend?: boolean; active?: boolean; blocked?: string[] } = {}) =>
    act(async () =>
      root.render(
        fresh(<I18nProvider lang={lang}>
          <DebugProvider>
            <BlocksProvider initial={props.blocked ?? []}>
            <DirectProvider initialUnread={0}>
              <DirectWorkspace
                viewer={me}
                initialConversations={[summary("c1", "Bob", "Yes, and it looks `fine`", { unread: 1 })]}
                initialNow="2026-12-15T10:05:00.000Z"
                active={props.active === false ? null : { id: "c1", other: { id: "u-bob", name: "Bob" }, canSend: props.canSend ?? true }}
              />
            </DirectProvider>
            </BlocksProvider>
          </DebugProvider>
        </I18nProvider>),
      ),
    );
  const texts = () => [...container.querySelectorAll(".message-text")].map((n) => n.textContent);

  it("shows the messages in the channel chat's list with its formatting, and the list beside it", async () => {
    serve();
    await show("en");
    expect(texts()).toEqual(["Did you see the draft?", "Yes, and it looks fine"]);
    expect(container.querySelector(".message-text strong")!.textContent).toBe("the draft");
    expect(container.querySelector(".message-text code")!.textContent).toBe("fine");
    expect(container.querySelector(".chat-channel-name")!.textContent).toBe("Conversation with Bob");
    expect(container.querySelectorAll("a.direct-row")).toHaveLength(1);
    expect(container.querySelector(".message-author")!.textContent).toBe("Bob");
  });

  it("has no replies, reactions or typing line, and says how to send in a conversation", async () => {
    serve();
    await show("en");
    const first = container.querySelector<HTMLElement>("[data-message-id='m1']")!;
    await act(async () => first.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    await act(async () => first.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false })));
    expect(container.querySelector("[aria-label='Reply']")).toBeNull();
    expect(container.querySelector("[aria-label='Add reaction']")).toBeNull();
    expect(container.querySelector(".message-input-hint")!.textContent).toBe("Enter sends. Shift+Enter adds a line.");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/typing"))).toBe(false);
  });

  it("lets the person edit and delete their own message and nobody else's", async () => {
    serve();
    await show("en");
    const hover = (id: string) => act(async () => container.querySelector<HTMLElement>(`[data-message-id='${id}']`)!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    await hover("m2");
    // React's onMouseEnter listens to mouseover
    expect(container.querySelector("[data-message-id='m2'] [aria-label='Edit message']")).not.toBeNull();
    expect(container.querySelector("[data-message-id='m2'] [aria-label='Delete message']")).not.toBeNull();
    await hover("m1");
    expect(container.querySelector("[data-message-id='m1'] [aria-label='Edit message']")).toBeNull();
    expect(container.querySelector("[data-message-id='m1'] [aria-label='Delete message']")).toBeNull();
  });

  it("sends through the conversation's route and shows the sent message once", async () => {
    serve();
    await show("en");
    const field = container.querySelector<HTMLTextAreaElement>("textarea.message-input-field")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "On my way");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => container.querySelector<HTMLFormElement>("form.message-input-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

    const post = fetchMock.mock.calls.find(([url, init]) => url === "/api/conversations/c1/messages" && init?.method === "POST")!;
    expect(JSON.parse(post[1].body)).toMatchObject({ content: "On my way", sequence: 1 });
    expect(JSON.parse(post[1].body)).not.toHaveProperty("replyToId");
    expect(texts()).toEqual(["Did you see the draft?", "Yes, and it looks fine", "On my way"]);
  });

  it("takes a message from the stream, and the list moves to the top with its start", async () => {
    serve();
    await show("en");
    await act(async () => FakeEventSource.latest.emit({ type: "dm.created", message: wire("m5", 4, { content: "ping" }) }));
    expect(texts().at(-1)).toBe("ping");
    expect(container.querySelector(".direct-row-text")!.textContent).toBe("ping");
  });

  it("posts the read once the newest message has been in view, and the dot clears", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      serve();
      await show("en");
      await act(async () => void (await vi.advanceTimersByTimeAsync(500)));
      const read = fetchMock.mock.calls.find(([url]) => url === "/api/conversations/c1/read")!;
      expect(JSON.parse(read[1].body)).toEqual({ upTo: "m2" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells the person who blocked the other so, with the way back, and keeps the history", async () => {
    serve(false);
    await show("en", { canSend: false, blocked: ["u-bob"] });
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector(".notice")!.textContent).toContain("You have blocked Bob");
    expect(container.querySelector(".notice")!.textContent).toContain("Unblock them in Settings");
    // Bob's messages are notices here too, and the one who blocked can open them
    expect(texts()).toEqual(["Yes, and it looks fine"]);
    expect(container.querySelectorAll(".message-blocked")).toHaveLength(1);
    await show("sv", { canSend: false, blocked: ["u-bob"] });
    expect(container.querySelector(".notice")!.textContent).toContain("Du har blockerat Bob");
  });

  it("tells the person who was blocked nothing more than that they cannot send", async () => {
    serve(false);
    await show("en", { canSend: false });
    const note = container.querySelector(".notice")!.textContent!;
    expect(note).not.toMatch(/block/i);
    expect(container.querySelectorAll(".message-blocked")).toHaveLength(0);
  });

  it("replaces the composer with a note when the person cannot be written to, in both languages", async () => {
    serve(false);
    await show("en", { canSend: false });
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector(".notice")!.textContent).toContain("cannot send new messages");
    expect(texts()).toHaveLength(2); // the history stays
    await show("sv", { canSend: false });
    expect(container.querySelector(".notice")!.textContent).toContain("kan inte skicka nya meddelanden");
  });

  it("shows the list and a prompt on the list's own address", async () => {
    serve();
    await show("sv", { active: false });
    expect(container.querySelector(".state-title")!.textContent).toBe("Välj en konversation");
    expect(container.querySelector("textarea")).toBeNull();
    // The bar over the list holds only the way to the drawer, so no title of a conversation
    expect(container.querySelector(".chat-channel-bar")!.className).toContain("is-bare");
    expect(container.querySelector(".chat-channel-title")).toBeNull();
  });

  it("fetches the page again each time the stream opens", async () => {
    serve();
    await show("en");
    const before = fetchMock.mock.calls.filter(([url]) => url === "/api/conversations/c1/messages").length;
    await act(async () => FakeEventSource.latest.open());
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/conversations/c1/messages").length).toBeGreaterThan(before);
  });
});
