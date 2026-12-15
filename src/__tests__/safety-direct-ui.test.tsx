// Blocking and reporting from the bar of a conversation, and a blocked person's hit in the search, in both languages: the
// person's own button needs no message of theirs, a report of a person met in a conversation goes to the site's owner
// (no server in the request), and a block made there is felt by the composer at once.
import { act, createRef, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DirectProvider from "@/components/direct/DirectProvider";
import ConversationList from "@/components/direct/ConversationList";
import DirectWorkspace from "@/components/direct/DirectWorkspace";
import { SearchPanel, emptySearch, type SearchHit } from "@/components/chat/MessageSearch";
import { BlocksProvider } from "@/components/safety/BlocksProvider";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import type { ConversationSummary } from "@/lib/direct";
import type { DirectMessageWire } from "@/lib/realtime/direct";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/meddelanden" }));

class FakeEventSource {
  static CLOSED = 2;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener() {}
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
}

const me = { id: "u-me", name: "Me" };
const bob = { id: "u-bob", name: "Bob" };

const wire = (id: string, minute: number, content: string): DirectMessageWire => ({
  id,
  clientId: `client-${id}`,
  content,
  status: "SENT",
  sentAt: new Date(Date.UTC(2026, 11, 15, 10, minute)).toISOString(),
  sequence: minute,
  conversationId: "c1",
  createdAt: new Date(Date.UTC(2026, 11, 15, 10, minute)).toISOString(),
  editedAt: null,
  author: bob,
  attachments: [],
});

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

let renders = 0;
const fresh = (node: ReactNode) => <Fragment key={++renders}>{node}</Fragment>;
const answer = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
const click = (target: Element | null) => act(async () => void target!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
const buttonWithText = (text: string, within: ParentNode = container) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text) ?? null;
const submit = (form: HTMLFormElement) => act(async () => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const calls = (method: string) => fetchMock.mock.calls.filter(([, init]) => init?.method === method);

beforeEach(() => {
  vi.clearAllMocks();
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

describe.each(["en", "sv"] as const)("the bar of a conversation (%s)", (lang: Lang) => {
  const s = dictionary[lang].safety;
  // The route the workspace reads the conversation from, with a block that follows the calls made to it
  let canSend: boolean;

  const serve = () => {
    canSend = true;
    fetchMock.mockImplementation((input: string, init?: RequestInit) => {
      if (input === "/api/blocks" && init?.method === "POST") {
        canSend = false;
        return answer({ block: { userId: bob.id } }, 201);
      }
      if (input === `/api/blocks/${bob.id}` && init?.method === "DELETE") {
        canSend = true;
        return answer({ ok: true });
      }
      if (input === "/api/reports" && init?.method === "POST") return answer({ report: { id: "r1" } }, 201);
      if (input === "/api/conversations") return answer({ conversations: [] });
      if (input === "/api/conversations/c1") return answer({ conversation: { id: "c1", other: bob, canSend } });
      if (input === "/api/conversations/c1/messages") return answer({ messages: [wire("m1", 1, "hello from Bob")] });
      if (input === "/api/conversations/c1/read") return answer({ conversationId: "c1", lastReadAt: "2026-12-15T10:02:00.000Z" });
      return answer({ error: `unexpected ${input}` }, 500);
    });
  };

  const summary: ConversationSummary = {
    id: "c1",
    other: bob,
    last: { excerpt: "hello from Bob", sentAt: "2026-12-15T10:00:00.000Z", authorId: bob.id },
    unread: 0,
  };

  const show = (props: { other?: typeof bob | null; blocked?: string[] } = {}) =>
    act(async () =>
      root.render(
        fresh(
          <I18nProvider lang={lang}>
            <DebugProvider>
              <BlocksProvider initial={props.blocked ?? []}>
                <DirectProvider initialUnread={0}>
                  <DirectWorkspace
                    viewer={me}
                    initialConversations={[summary]}
                    initialNow="2026-12-15T10:05:00.000Z"
                    active={{ id: "c1", other: props.other === undefined ? bob : props.other, canSend: !(props.blocked ?? []).includes(bob.id) }}
                  />
                </DirectProvider>
              </BlocksProvider>
            </DebugProvider>
          </I18nProvider>,
        ),
      ),
    );

  const toggle = () => container.querySelector<HTMLButtonElement>(".direct-bar-more");
  const panel = () => container.querySelector<HTMLElement>(".direct-safety");

  it("has a button for the person, named for them, that opens Block and Report under the bar", async () => {
    serve();
    await show();
    expect(toggle()!.getAttribute("aria-label")).toBe(s.moreTitle("Bob"));
    expect(toggle()!.getAttribute("aria-expanded")).toBe("false");
    expect(panel()).toBeNull();
    await click(toggle());
    expect(toggle()!.getAttribute("aria-expanded")).toBe("true");
    expect(buttonWithText(s.block, panel()!)).not.toBeNull();
    expect(buttonWithText(s.report, panel()!)).not.toBeNull();
    // The panel is its own row between the bar and the messages, not inside the message list
    expect(panel()!.previousElementSibling!.classList.contains("chat-channel-bar")).toBe(true);
    await click(toggle());
    expect(panel()).toBeNull();
  });

  it("asks before it blocks, sends nothing until the question is answered, and then takes the composer away", async () => {
    serve();
    await show();
    await click(toggle());
    await click(buttonWithText(s.block, panel()!));
    expect(panel()!.textContent).toContain(s.confirmBlock("Bob"));
    expect(calls("POST")).toHaveLength(0);

    await click(buttonWithText(s.blockConfirm, panel()!.querySelector(".safety-form")!));
    const [url, init] = calls("POST")[0];
    expect(url).toBe("/api/blocks");
    expect(JSON.parse(init.body)).toEqual({ userId: bob.id });
    expect(panel()).toBeNull();
    // The workspace asks the server again, which now says the person cannot send: the composer gives way to the note
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector(".notice")!.textContent).toContain(dictionary[lang].safety.blockedByYou("Bob"));
    // Bob's message is a notice now
    expect(container.querySelectorAll(".message-blocked")).toHaveLength(1);
  });

  it("takes a block back from the same button and gives the composer back", async () => {
    serve();
    canSend = false;
    await show({ blocked: [bob.id] });
    expect(container.querySelector("textarea")).toBeNull();
    await click(toggle());
    expect(buttonWithText(s.block, panel()!)).toBeNull();
    await click(buttonWithText(s.unblock, panel()!));
    expect(calls("DELETE")[0][0]).toBe(`/api/blocks/${bob.id}`);
    expect(panel()).toBeNull();
    expect(container.querySelector("textarea")).not.toBeNull();
    expect(container.querySelectorAll(".message-blocked")).toHaveLength(0);
  });

  it("reports the person with no server in the request, so it goes to the site's owner, and says so", async () => {
    serve();
    await show();
    await click(toggle());
    await click(buttonWithText(s.report, panel()!));
    const form = panel()!.querySelector<HTMLFormElement>("form.safety-form")!;
    expect(form.getAttribute("aria-label")).toBe(s.reportUserTitle("Bob"));
    expect(form.textContent).toContain(s.reportPersonToSiteOwner);
    expect(form.textContent).not.toContain(s.reportToSiteOwner);
    await submit(form);
    const [url, init] = calls("POST")[0];
    expect(url).toBe("/api/reports");
    expect(JSON.parse(init.body)).toEqual({ kind: "user", userId: bob.id, reason: "HARASSMENT" });
    expect(panel()!.textContent).toContain(s.reportSent);
    await click(buttonWithText(dictionary[lang].common.close, panel()!));
    expect(panel()).toBeNull();
  });

  it("closes on Escape and gives the focus back to the button", async () => {
    serve();
    await show();
    await click(toggle());
    await act(async () => void panel()!.querySelector(".member-safety-buttons")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it("has no button when the account is gone, since there is no one to block or report", async () => {
    serve();
    await show({ other: null });
    expect(toggle()).toBeNull();
  });

  it("does not carry the open panel over to another conversation", async () => {
    serve();
    await show();
    await click(toggle());
    expect(panel()).not.toBeNull();
    await show();
    expect(panel()).toBeNull();
  });
});

describe.each(["en", "sv"] as const)("a blocked person's hit in the search (%s)", (lang: Lang) => {
  const s = dictionary[lang].safety;
  const hit = (id: string, author: { id: string; name: string }, text: string, marked = false): SearchHit =>
    ({
      message: {
        id,
        clientId: `client-${id}`,
        content: text,
        status: "SENT",
        sentAt: "2026-12-15T10:00:00.000Z",
        sequence: 1,
        serverId: "s1",
        channelId: "c1",
        createdAt: "2026-12-15T10:00:00.000Z",
        member: null,
        author,
        ...(marked && { authorBlocked: true as const }),
      },
      channel: { id: "c1", name: "general" },
      snippet: [{ text, match: false }],
    }) as unknown as SearchHit;

  const results = [hit("h1", bob, "a rude thing from Bob", true), hit("h2", { id: "u-carla", name: "Carla" }, "a kind thing from Carla"), hit("h3", { id: "u-dmitri", name: "Dmitri" }, "a thing from Dmitri")];

  const open = async (blockedIds: string[]) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fetchMock.mockImplementation(() => answer({ results, nextCursor: null }));
      await act(async () =>
        root.render(
          <I18nProvider lang={lang}>
            <BlocksProvider initial={blockedIds}>
              <SearchPanel
                id="search"
                serverId="s1"
                state={{ ...emptySearch, q: "thing", open: true }}
                members={[]}
                channels={[]}
                inputRef={createRef<HTMLInputElement>()}
                onChange={() => {}}
                onClose={() => {}}
                onPick={() => {}}
              />
            </BlocksProvider>
          </I18nProvider>,
        ),
      );
      await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
    } finally {
      vi.useRealTimers();
    }
  };
  const snippets = () => [...container.querySelectorAll(".search-hit-snippet")].map((n) => n.textContent);

  it("shows a notice in place of the text the server marked, and the text of everyone else", async () => {
    await open([]);
    expect(snippets()).toEqual([s.blockedMessage, "a kind thing from Carla", "a thing from Dmitri"]);
    // The name stays, so the hit can be told from another, and it still opens the message
    expect([...container.querySelectorAll(".search-hit-author")].map((n) => n.textContent)).toEqual(["Bob", "Carla", "Dmitri"]);
    expect(container.textContent).not.toContain("a rude thing from Bob");
  });

  it("hides the hits of a person blocked since the answer was marked, from the viewer's own list", async () => {
    await open(["u-dmitri"]);
    expect(snippets()).toEqual([s.blockedMessage, "a kind thing from Carla", s.blockedMessage]);
    expect(container.textContent).not.toContain("a thing from Dmitri");
  });
});

describe.each(["en", "sv"] as const)("the list of conversations (%s)", (lang: Lang) => {
  const s = dictionary[lang].safety;
  const row = (id: string, other: { id: string; name: string }, text: string, authorId: string): ConversationSummary => ({
    id,
    other,
    last: { excerpt: text, sentAt: "2026-12-15T10:00:00.000Z", authorId },
    unread: 0,
  });
  const conversations = [row("c1", bob, "a rude thing from Bob", bob.id), row("c2", { id: "u-carla", name: "Carla" }, "a kind thing from Carla", "u-carla")];

  it("shows a notice in place of the last message of a person the viewer has blocked, and the other rows as they are", async () => {
    await act(async () =>
      root.render(
        <I18nProvider lang={lang}>
          <BlocksProvider initial={[bob.id]}>
            <ConversationList conversations={conversations} activeId={null} viewer={me} now={new Date("2026-12-15T10:05:00.000Z")} />
          </BlocksProvider>
        </I18nProvider>,
      ),
    );
    expect([...container.querySelectorAll(".direct-row-text")].map((n) => n.textContent)).toEqual([s.blockedMessage, "a kind thing from Carla"]);
    expect(container.textContent).not.toContain("a rude thing from Bob");
    // The name and the time stay, so the row can still be found and opened
    expect([...container.querySelectorAll(".direct-row-name")].map((n) => n.textContent)).toEqual(["Bob", "Carla"]);
  });
});
