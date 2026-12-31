// The search in the workspace: Ctrl + K and / reach the box, typing asks the device once with the filters and the server nothing, the
// hits show their channel and the matched words (and nothing from a message is read as markup), and a hit opens its channel at the
// message, which is read from the device when the list does not hold it.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { RealtimeChannel, WireEvent } from "@/lib/realtime/bus";
import { fakeSealed, held } from "./fake-sealed";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// The chat is covered elsewhere; here it shows what the workspace hands it, and the anchor it was asked to open at.
vi.mock("@/components/chat/ChatContainer", () => ({
  default: ({
    channelId,
    messages,
    anchor,
  }: {
    channelId: string;
    messages: { id: string; content: string }[];
    anchor?: { id: string; n: number } | null;
  }) => (
    <div data-testid="chat" data-channel={channelId} data-anchor={anchor ? `${anchor.id}:${anchor.n}` : ""}>
      {messages.map((m) => (
        <p key={m.id}>{m.content}</p>
      ))}
    </div>
  ),
}));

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
  emit(event: WireEvent) {
    for (const listener of this.listeners.get(event.type) ?? []) listener({ data: JSON.stringify(event) });
  }
  static get latest() {
    return FakeEventSource.instances[FakeEventSource.instances.length - 1];
  }
}

const channel = (id: string, name: string, position: number): RealtimeChannel => ({
  id,
  name,
  position,
  serverId: "s1",
  createdAt: "2026-12-14T09:00:00.000Z",
});
const channels = [channel("c1", "general", 0), channel("c2", "routes", 1)];

const me = { id: "member-me", role: "GUEST" as const, user: { id: "user-me", name: "Me" } };
const members = [me.user, { id: "user-bob", name: "Bob" }];

/** A search hit as the device answers it. */
const hit = (id: string, channelId: string, name: string, parts: { text: string; match: boolean }[], author: string | null = "Bob") => ({
  message: {
    ...held(id, channelId, parts.map((p) => p.text).join("")),
    member: author ? { id: `member-${author}`, role: "GUEST", user: { id: `user-${author.toLowerCase()}`, name: author, avatarId: null } } : null,
  },
  channel: { id: channelId, name },
  snippet: parts,
});

describe("search in the workspace", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;
  let device: ReturnType<typeof fakeSealed>;
  let searchAnswer: { results: ReturnType<typeof hit>[]; nextCursor: string | null };

  const render = (channelId: string | null, lang: Lang = "en") =>
    act(async () =>
      root.render(
        <I18nProvider lang={lang}>
          <DebugProvider>
            <ServerWorkspace
              serverId="s1"
              header={<h1>Crew</h1>}
              initialChannels={channels}
              channelId={channelId}
              currentMember={me}
              isRestricted={false}
              initialMembers={members}
              initialUnread={{}}
              sealed={device.sealed}
            />
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  const box = () => container.querySelector<HTMLInputElement>("input[type=search]")!;
  const panel = () => container.querySelector(".search-panel");
  const chat = () => container.querySelector("[data-testid=chat]")!;
  const chatText = () => chat().textContent ?? "";
  const searchCalls = () => device.sealed.search.mock.calls;

  const key = (init: KeyboardEventInit, target: EventTarget = window) =>
    act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));

  /** Type into a field the way a person does: the value changes and React hears an input event. */
  const type = (field: HTMLInputElement | HTMLSelectElement, value: string) =>
    act(async () => {
      const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    });

  /** Let the page run, inside act so React's updates are flushed, until the condition holds. */
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 100 && !condition(); i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    expect(condition()).toBe(true);
  };

  /** Type a query and wait for its answer to be drawn. */
  const search = async (q: string) => {
    await type(box(), q);
    await until(() => searchCalls().length > 0 && container.querySelector("[aria-busy=true]") === null);
  };

  const click = (el: Element) => act(async () => void (el as HTMLElement).click());

  beforeEach(() => {
    router.push.mockClear();
    router.replace.mockClear();
    FakeEventSource.instances = [];
    searchAnswer = { results: [], nextCursor: null };
    device = fakeSealed({ c1: [held("m9", "c1", "newest in general", 9)], c2: [held("r9", "c2", "newest in routes", 9)] });
    device.sealed.search.mockImplementation(async () => searchAnswer);
    fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/members")) return { ok: true, status: 200, json: async () => ({ members: members.map((user) => ({ user })) }) };
      return { ok: true, status: 200, json: async () => ({ channels }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("EventSource", FakeEventSource);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  describe("the box", () => {
    it("sits in the channel column under the server's name", async () => {
      await render("c1");
      const column = container.querySelector(".channel-column")!;
      expect(column.contains(box())).toBe(true);
      expect(box().getAttribute("aria-label")).toBe("Search messages");
      expect(panel()).toBeNull();
    });

    it("is focused by Ctrl + K, whatever has the focus, and by / when no field has it", async () => {
      await render("c1");
      await key({ key: "k", ctrlKey: true });
      expect(document.activeElement).toBe(box());
      // Focus alone replaces nothing: the chat stays until two characters are typed
      expect(panel()).toBeNull();

      box().blur();
      await key({ key: "/" });
      expect(document.activeElement).toBe(box());
    });

    it("is not drawn with the encryption off, since only a device can search, and Ctrl + K and / stay the browser's", async () => {
      await act(async () =>
        root.render(
          <I18nProvider lang="en">
            <DebugProvider>
              <ServerWorkspace serverId="s1" header={<h1>Crew</h1>} initialChannels={channels} channelId="c1" currentMember={me} isRestricted={false} initialMembers={members} initialUnread={{}} />
            </DebugProvider>
          </I18nProvider>,
        ),
      );
      expect(container.querySelector(".channel-column")).not.toBeNull();
      expect(box()).toBeNull();
      for (const init of [{ key: "k", ctrlKey: true }, { key: "k", metaKey: true }, { key: "/" }]) {
        const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
        await act(async () => void window.dispatchEvent(event));
        expect(event.defaultPrevented, JSON.stringify(init)).toBe(false);
      }
      expect(document.activeElement).toBe(document.body);
      expect(panel()).toBeNull();
    });

    it("leaves / alone while a field has the focus, so it can be typed", async () => {
      await render("c1");
      const field = document.createElement("textarea");
      container.appendChild(field);
      field.focus();
      const event = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
      await act(async () => void field.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(field);

      // Ctrl + K still reaches the box from inside a field
      await key({ key: "k", ctrlKey: true }, field);
      expect(document.activeElement).toBe(box());
    });

    it("closes the panel with Escape and keeps what was typed", async () => {
      await render("c1");
      await key({ key: "k", ctrlKey: true });
      await type(box(), "stove");
      await key({ key: "Escape" }, box());
      expect(panel()).toBeNull();
      expect(box().value).toBe("stove");
    });
  });

  describe("searching", () => {
    it("asks for at least two characters and sends nothing before that", async () => {
      await render("c1");
      await key({ key: "k", ctrlKey: true });
      await type(box(), "s");
      expect(panel()).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(searchCalls()).toEqual([]);
    });

    it("leaves the chat in place while the search box has the focus and fewer than two characters are typed", async () => {
      await render("c1");
      await act(async () => box().focus());
      expect(document.activeElement).toBe(box());
      expect(panel()).toBeNull();
      expect(chatText()).toContain("newest in general");
      await type(box(), "s");
      expect(panel()).toBeNull();
      expect(chatText()).toContain("newest in general");
      await type(box(), "st");
      expect(panel()).not.toBeNull();
    });

    it("asks for two characters when the query is cut back below that with the panel open", async () => {
      await render("c1");
      await type(box(), "st");
      await type(box(), "s");
      expect(container.querySelector(".search-status")!.textContent).toBe("Type at least two characters to search.");
    });

    it("sends the query once typing pauses, and lists the hits with their channel, author and matched words", async () => {
      searchAnswer = {
        results: [
          hit("h1", "c2", "routes", [{ text: "Bring a ", match: false }, { text: "stove", match: true }, { text: " and a pot", match: false }]),
          hit("h2", "c1", "general", [{ text: "Left behind: the ", match: false }, { text: "stove", match: true }], null),
        ],
        nextCursor: null,
      };
      await render("c1");
      await key({ key: "k", ctrlKey: true });
      await search("stove");

      expect(searchCalls()).toHaveLength(1);
      expect(searchCalls()[0]).toEqual([expect.objectContaining({ q: "stove" }), null]);
      // The words that are searched for never reach the server
      expect(fetchMock.mock.calls.map((c) => String(c[0])).join(" ")).not.toMatch(/search|stove/);
      const hits = [...container.querySelectorAll(".search-hit")];
      expect(hits).toHaveLength(2);
      expect(hits[0].textContent).toContain("routes");
      expect(hits[0].textContent).toContain("Bob");
      expect([...hits[0].querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["stove"]);
      expect(hits[1].textContent).toContain("Deleted user");
      expect(container.querySelector(".search-status")!.textContent).toBe("2 results");
    });

    it("draws what a message contains as text and builds no element from it", async () => {
      searchAnswer = {
        results: [
          hit("h1", "c1", "general", [
            { text: '<img src=x onerror="alert(1)"> <script>alert(2)</script> ', match: false },
            { text: "<b>stove</b>", match: true },
          ]),
        ],
        nextCursor: null,
      };
      await render("c1");
      await key({ key: "k", ctrlKey: true });
      await search("stove");

      const snippet = container.querySelector(".search-hit-snippet")!;
      expect(snippet.querySelector("img, script, b")).toBeNull();
      expect(snippet.textContent).toContain('<img src=x onerror="alert(1)">');
      expect(snippet.textContent).toContain("<b>stove</b>");
      expect(snippet.querySelectorAll("mark")).toHaveLength(1);
    });

    it("says so when nothing matches", async () => {
      await render("c1");
      await key({ key: "k", ctrlKey: true });
      await search("zzzz");
      expect(container.querySelector(".search-status")!.textContent).toBe("No messages found.");
    });

    it("says so when the search fails, and tries again on request", async () => {
      await render("c1");
      await key({ key: "k", ctrlKey: true });
      device.sealed.search.mockRejectedValueOnce(new Error("The device is not ready"));
      await type(box(), "stove");
      await until(() => container.querySelector(".search-error") !== null);
      expect(container.querySelector(".search-error")!.textContent).toContain("The search failed.");

      searchAnswer = { results: [hit("h1", "c1", "general", [{ text: "stove", match: true }])], nextCursor: null };
      await click(container.querySelector(".search-error button")!);
      await until(() => container.querySelector(".search-hit") !== null);
    });

    it("sends the author, the channel and the dates as filters", async () => {
      await render("c1");
      await key({ key: "k", ctrlKey: true });
      await type(box(), "st"); // the panel with the filters opens once two characters are typed
      const [from, channelSelect] = [...container.querySelectorAll<HTMLSelectElement>(".search-filter select")];
      const [after, before] = [...container.querySelectorAll<HTMLInputElement>(".search-filter input[type=date]")];
      expect([...from.options].map((o) => o.textContent)).toEqual(["Anyone", "Me", "Bob"]);
      expect([...channelSelect.options].map((o) => o.textContent)).toEqual(["All channels", "# general", "# routes"]);

      await type(from, "user-bob");
      await type(channelSelect, "c2");
      await type(after, "2026-12-10");
      await type(before, "2026-12-12");
      await type(box(), "stove");
      await until(() => searchCalls().length > 0);

      // The dates are as the fields hold them; the device reads them as days of the viewer's own zone (EncryptedServerWorkspace)
      expect(searchCalls().at(-1)![0]).toMatchObject({ q: "stove", from: "user-bob", channel: "c2", after: "2026-12-10", before: "2026-12-12" });
    });

    it("asks for the next page with the cursor and adds its hits below the others", async () => {
      searchAnswer = { results: [hit("h1", "c1", "general", [{ text: "stove", match: true }])], nextCursor: "CURSOR1" };
      await render("c1");
      await key({ key: "k", ctrlKey: true });
      await search("stove");
      expect(container.querySelector(".search-status")!.textContent).toBe("1+ results");

      searchAnswer = { results: [hit("h2", "c1", "general", [{ text: "stove again", match: true }])], nextCursor: null };
      await click(container.querySelector(".search-more")!);
      await until(() => container.querySelectorAll(".search-hit").length === 2);
      expect(searchCalls().at(-1)![1]).toBe("CURSOR1");
      expect(container.querySelector(".search-more")).toBeNull();
      expect(container.querySelector(".search-status")!.textContent).toBe("2 results");
    });

    it("is written in Swedish on the Swedish pages", async () => {
      await render("c1", "sv");
      expect(box().getAttribute("aria-label")).toBe("Sök i meddelanden");
      await key({ key: "k", ctrlKey: true });
      await type(box(), "s");
      await type(box(), "st");
      await type(box(), "s");
      expect(container.querySelector(".search-status")!.textContent).toBe("Skriv minst två tecken för att söka.");
      const labels = [...container.querySelectorAll(".search-filter > span")].map((s) => s.textContent);
      expect(labels).toEqual(["Avsändare", "Kanal", "Från och med", "Till och med"]);
    });
  });

  describe("opening a hit", () => {
    const pick = async () => {
      searchAnswer = { results: [hit("h1", "c2", "routes", [{ text: "stove", match: true }])], nextCursor: null };
      await key({ key: "k", ctrlKey: true });
      await search("stove");
      await click(container.querySelector(".search-hit")!);
    };

    it("opens the hit's channel and reads it from the device around the message", async () => {
      device.messages.c2 = [held("r8", "c2", "before it", 8), held("h1", "c2", "stove", 9)];
      await render("c1");
      await pick();
      expect(router.push).toHaveBeenCalledWith("/en/servers/s1/c2");
      expect(panel()).toBeNull();

      // The route changes, the page is for the new channel
      await render("c2");
      expect(device.sealed.page).toHaveBeenCalledWith("c2", "h1");
      expect(chat().getAttribute("data-channel")).toBe("c2");
      expect(chat().getAttribute("data-anchor")).toMatch(/^h1:\d+$/);
      expect(chatText()).toBe("before itstove");
    });

    it("reads the channel again when the hit is in the open channel but not in the list", async () => {
      searchAnswer = { results: [hit("h1", "c1", "general", [{ text: "stove", match: true }])], nextCursor: null };
      await render("c1");
      device.sealed.page.mockImplementation(async (_channel, around) => ({ messages: around ? [held("h1", "c1", "an old stove", 1), held("h2", "c1", "after it", 2)] : [], hasOlder: false }));
      await key({ key: "k", ctrlKey: true });
      await search("stove");
      await click(container.querySelector(".search-hit")!);

      expect(router.push).not.toHaveBeenCalled();
      await until(() => chatText() === "an old stoveafter it");
      expect(chat().getAttribute("data-anchor")).toMatch(/^h1:\d+$/);
    });

    it("scrolls to a hit the list already holds, with no new read of the messages", async () => {
      searchAnswer = { results: [hit("m9", "c1", "general", [{ text: "newest", match: true }])], nextCursor: null };
      await render("c1");
      const before = device.sealed.page.mock.calls.length;
      await key({ key: "k", ctrlKey: true });
      await search("newest");
      await click(container.querySelector(".search-hit")!);
      expect(device.sealed.page.mock.calls.length).toBe(before);
      expect(chat().getAttribute("data-anchor")).toMatch(/^m9:\d+$/);
    });

    it("shows the newest messages when the message is gone by the time it is read", async () => {
      await render("c1");
      await pick();
      await render("c2");
      await until(() => chatText() === "newest in routes");
    });
  });
});
