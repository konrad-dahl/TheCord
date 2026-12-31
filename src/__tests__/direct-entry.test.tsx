// The ways to a direct conversation that stand outside it: the list of conversations, the Messages entry in the header, the Message
// button in the member list, and the person's one live connection behind them. Both languages. The conversation itself is in
// e2ee-direct-screens.test.tsx.
import { act, Fragment, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ConversationList from "@/components/direct/ConversationList";
import DirectProvider, { useDirect, type DirectSignal } from "@/components/direct/DirectProvider";
import HeaderNav from "@/components/HeaderNav";
import MembersList from "@/components/chat/MembersList";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { ConversationSummary } from "@/lib/direct";
import { sortConversations } from "@/lib/realtime/direct-client";
import type { DirectEvent } from "@/lib/realtime/direct";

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

describe("the order of the conversations", () => {
  it("is the newest message first, and one with none last", () => {
    const at = (id: string, sentAt: string | null) => summary(id, "Bob", "hi", { last: sentAt ? { excerpt: "hi", sentAt, authorId: "u-bob" } : null });
    const list = [at("none", null), at("old", "2026-12-14T10:00:00.000Z"), at("new", "2026-12-15T10:00:00.000Z")];
    expect(sortConversations(list).map((c) => c.id)).toEqual(["new", "old", "none"]);
    // The list it was given is left as it was
    expect(list.map((c) => c.id)).toEqual(["none", "old", "new"]);
  });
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
  it("links to the list in each language", async () => {
    const entry = () => [...container.querySelectorAll("a.header-nav-link")][1];
    await act(async () => root.render(fresh(<I18nProvider lang="en"><HeaderNav /></I18nProvider>)));
    expect(entry().getAttribute("href")).toBe("/en/messages");
    expect(entry().textContent).toBe("Messages");
    await act(async () => root.render(fresh(<I18nProvider lang="sv"><HeaderNav /></I18nProvider>)));
    expect(entry().getAttribute("href")).toBe("/meddelanden");
    expect(entry().textContent).toBe("Meddelanden");
  });
});

describe("the person's live connection", () => {
  const heard: DirectSignal[] = [];
  function Listener() {
    const { subscribe } = useDirect();
    useEffect(() => subscribe((signal) => void heard.push(signal)), [subscribe]);
    return null;
  }
  const show = () =>
    act(async () =>
      root.render(
        <DirectProvider>
          <Listener />
          <Listener />
        </DirectProvider>,
      ),
    );
  beforeEach(() => void (heard.length = 0));

  it("is one, whoever listens, and tells each of them every time it opens, so what came while it was down is read", async () => {
    await show();
    expect(FakeEventSource.instances.map((s) => s.url)).toEqual(["/api/me/stream"]);
    await act(async () => FakeEventSource.latest.open());
    await act(async () => FakeEventSource.latest.open());
    expect(heard.filter((signal) => signal.type === "connected")).toHaveLength(4);
    await act(async () => FakeEventSource.latest.emit({ type: "notifications.changed", serverId: "s1" }));
    expect(heard.slice(4)).toEqual([{ type: "notifications.changed", serverId: "s1" }, { type: "notifications.changed", serverId: "s1" }]);
  });

  it("is closed when the page goes", async () => {
    await show();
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

describe("a live connection that is refused", () => {
  it("asks once whether the account is suspended, and not when the browser reconnects by itself", async () => {
    fetchMock.mockImplementation(() => answer({ error: "beta_closed" }, 403));
    await act(async () => root.render(fresh(<DirectProvider>page</DirectProvider>)));
    const stream = FakeEventSource.latest;
    await act(async () => stream.open());
    stream.readyState = 0;
    await act(async () => stream.onerror?.());
    expect(fetchMock).not.toHaveBeenCalled();
    stream.readyState = FakeEventSource.CLOSED;
    await act(async () => stream.onerror?.());
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["/api/chat/me"]);
  });
});
