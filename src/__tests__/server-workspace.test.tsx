// The workspace: one live connection per server that stays open when the viewer opens another channel, a chat that
// shows only its channel's messages as the device holds them, a list of channels that follows the stream, and Alt + Up and Down between channels.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { RealtimeChannel, WireEvent } from "@/lib/realtime/bus";
import { fakeSealed, held } from "./fake-sealed";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// The chat itself is covered elsewhere; here it only shows what the workspace hands it.
vi.mock("@/components/chat/ChatContainer", () => ({
  default: ({ channelId, messages, loaded, stale = false }: { channelId: string; messages: { id: string; content: string }[]; loaded: boolean; stale?: boolean }) => (
    <div data-testid="chat" data-channel={channelId} data-loaded={String(loaded)} data-stale={String(stale)}>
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
  open() {
    this.readyState = 1;
    this.onopen?.();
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
  topic: null,
  serverId: "s1",
  createdAt: "2026-12-14T09:00:00.000Z",
});
const channels = [channel("c1", "general", 0), channel("c2", "critique", 1), channel("c3", "assets", 2)];

const me = { id: "member-me", role: "GUEST" as const, user: { id: "user-me", name: "Me" } };

describe("ServerWorkspace", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;
  let device: ReturnType<typeof fakeSealed>;

  const render = (channelId: string | null, extra: ReactNode = null) =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <ServerWorkspace
              serverId="s1"
              header={<h1>Crew</h1>}
              initialChannels={channels}
              channelId={channelId}
              currentMember={me}
              isRestricted={false}
              initialMembers={[me.user]}
              initialUnread={{}}
              sealed={device.sealed}
            />
            {extra}
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  const text = () => container.querySelector("[data-testid=chat]")?.textContent ?? "";
  const names = () => [...container.querySelectorAll("a[data-channel-link]")].map((a) => a.textContent);
  const emit = (event: WireEvent) => act(async () => FakeEventSource.latest.emit(event));
  const altKey = (key: string, target: EventTarget = window) =>
    act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true })));

  /** The fetch answers: the channel list and the members. */
  function answer() {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/members")) return { ok: true, status: 200, json: async () => ({ members: [{ user: me.user }] }) };
      return { ok: true, status: 200, json: async () => ({ channels }) };
    });
  }
  /** Something new was written, and the device took it in. */
  const write = (channelId: string, id: string, content: string, sequence: number) => {
    device.messages[channelId] = [...(device.messages[channelId] ?? []), held(id, channelId, content, sequence)];
    return act(async () => device.arrive());
  };

  beforeEach(() => {
    router.push.mockClear();
    router.replace.mockClear();
    FakeEventSource.instances = [];
    fetchMock = vi.fn();
    device = fakeSealed({ c1: [held("m1", "c1", "hello general")], c2: [held("m2", "c2", "hello critique")], c3: [] });
    answer();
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

  it("shows the channel column with the server's name on top, and the messages of the channel on show", async () => {
    await render("c1");
    expect(container.querySelector(".channel-column h1")!.textContent).toBe("Crew");
    expect(names()).toEqual(["#general", "#critique", "#assets"]);
    expect(container.querySelector(".chat-channel-title")!.textContent).toBe("#general");
    expect(text()).toBe("hello general");
  });

  it("asks the server for the channels, the members and who is in voice, and for no message", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    await render("c2");
    const asked = fetchMock.mock.calls.map((c) => String(c[0])).filter((url) => url !== "/api/presence");
    expect([...new Set(asked)].sort()).toEqual(["/api/servers/s1/channels", "/api/servers/s1/members", "/api/servers/s1/voice"]);
  });

  it("holds no message and says why while the encryption is off", async () => {
    await act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <ServerWorkspace serverId="s1" header={<h1>Crew</h1>} initialChannels={channels} channelId="c1" currentMember={me} isRestricted={false} initialMembers={[me.user]} initialUnread={{}} />
          </DebugProvider>
        </I18nProvider>,
      ),
    );
    expect(container.querySelector("[data-testid=chat]")).toBeNull();
    expect(container.querySelector("[data-no-encryption]")!.textContent).toContain("There are no messages here");
    expect(names()).toEqual(["#general", "#critique", "#assets"]);
    expect(fetchMock.mock.calls.map((c) => String(c[0])).filter((url) => /messages|unread|search|pins|\/read/.test(url))).toEqual([]);
  });

  it("shows the topic of the channel on show in the bar, as plain text, and nothing for a channel with none", async () => {
    channels[1] = { ...channels[1], topic: "Drafts <b>and</b> \"critique\"" };
    try {
      await render("c2");
      const topic = container.querySelector(".chat-channel-topic")!;
      expect(topic.textContent).toBe("Topic: Drafts <b>and</b> \"critique\"");
      expect(topic.querySelector("b")).toBeNull();
      expect(topic.getAttribute("title")).toBe("Drafts <b>and</b> \"critique\"");
      expect(container.querySelector(".chat-channel-title")!.textContent).toBe("#critique");

      await render("c1");
      expect(container.querySelector(".chat-channel-topic")).toBeNull();
    } finally {
      channels[1] = { ...channels[1], topic: null };
    }
  });

  it("follows a topic that is set or cleared while the channel is open", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    expect(container.querySelector(".chat-channel-topic")).toBeNull();
    await emit({ type: "channel.updated", channel: { ...channel("c1", "general", 0), topic: "Say hello" } });
    expect(container.querySelector(".chat-channel-topic")!.textContent).toBe("Topic: Say hello");
    await emit({ type: "channel.updated", channel: { ...channel("c1", "general", 0), topic: null } });
    expect(container.querySelector(".chat-channel-topic")).toBeNull();
  });

  it("opens one stream for the server", async () => {
    await render("c1");
    expect(FakeEventSource.instances.map((s) => s.url)).toEqual([expect.stringMatching(/^\/api\/servers\/s1\/stream\?tab=[\w-]{8,64}$/)]);
  });

  it("shows a new message of its own channel and ignores one of another channel", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());

    await write("c2", "m3", "said in critique", 5);
    expect(text()).toBe("hello general");

    await write("c1", "m4", "said in general", 6);
    expect(text()).toBe("hello generalsaid in general");
  });

  it("stays on the same connection when the viewer opens another channel, and shows that channel's messages", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    const stream = FakeEventSource.latest;

    await render("c2");

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(stream.readyState).not.toBe(FakeEventSource.CLOSED);
    expect(device.sealed.page).toHaveBeenLastCalledWith("c2", null);
    expect(container.querySelector("[data-testid=chat]")!.getAttribute("data-channel")).toBe("c2");
    expect(text()).toBe("hello critique");
    expect(container.querySelector("li.is-active")!.textContent).toContain("critique");

    await write("c1", "m5", "late one in general", 9);
    expect(text()).toBe("hello critique");
  });

  it("holds the old channel's messages in place, marked stale, until the new channel's page arrives", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    const slow = device.slowPage("c3");

    await render("c3");

    // The chat is never blank, and what it holds is marked as the last channel's, so the list can dim it and ignore the pointer
    expect(text()).toBe("hello general");
    expect(container.querySelector("[data-testid=chat]")!.getAttribute("data-stale")).toBe("true");
    expect(container.querySelector("[data-testid=chat]")!.getAttribute("data-loaded")).toBe("false");

    await act(async () => slow.resolve());
    expect(text()).toBe("");
    expect(container.querySelector("[data-testid=chat]")!.getAttribute("data-stale")).toBe("false");
    expect(container.querySelector("[data-testid=chat]")!.getAttribute("data-loaded")).toBe("true");
  });

  it("shows a channel seen a moment ago as it was while its page is fetched again, with no blank", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    await render("c2");
    expect(text()).toBe("hello critique");

    device.messages.c1 = [...device.messages.c1, held("m6", "c1", "written meanwhile", 7)];
    const slow = device.slowPage("c1");

    await render("c1");

    // Back in the channel: its kept messages are drawn at once, as loaded and not dimmed, while the page is still on the way
    const chat = container.querySelector("[data-testid=chat]")!;
    expect(chat.getAttribute("data-channel")).toBe("c1");
    expect(text()).toBe("hello general");
    expect(chat.getAttribute("data-loaded")).toBe("true");
    expect(chat.getAttribute("data-stale")).toBe("false");

    await act(async () => slow.resolve());
    expect(text()).toBe("hello generalwritten meanwhile");
  });

  it("shows a seen channel with something unread as it was, dimmed, until the device has read it again", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    await render("c2");
    // Something is written in the channel left behind
    device.unread.c1 = { count: 1, mentions: 0, replies: 0 };
    await write("c1", "m7", "new in general", 8);

    const slow = device.slowPage("c1");

    await render("c1");

    // The channel's own kept messages stand in place (not the channel left, not rows of placeholders) and say they are being refreshed
    const chat = container.querySelector("[data-testid=chat]")!;
    expect(text()).toBe("hello general");
    expect(chat.getAttribute("data-loaded")).toBe("false");
    expect(chat.getAttribute("data-stale")).toBe("true");

    await act(async () => slow.resolve());
    expect(text()).toBe("hello generalnew in general");
    expect(chat.getAttribute("data-loaded")).toBe("true");
    expect(chat.getAttribute("data-stale")).toBe("false");
  });

  it("never shows one channel's messages under another's name when the viewer goes back and forth between three channels", async () => {
    for (const id of ["c1", "c2", "c3"]) await render(id);
    const order = ["c1", "c3", "c2", "c1", "c2", "c3", "c1"];
    const content: Record<string, string> = { c1: "hello general", c2: "hello critique", c3: "" };
    for (const id of order) {
      await render(id);
      const chat = container.querySelector("[data-testid=chat]")!;
      expect(chat.getAttribute("data-channel")).toBe(id);
      // Loaded means its own messages and nothing else; a channel held in place says so
      if (chat.getAttribute("data-loaded") === "true") expect(text()).toBe(content[id]);
    }
  });

  it("drops a page that arrives after the viewer moved on to another channel", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    device.messages.c3 = [held("m9", "c3", "hello assets")];
    const late = device.slowPage("c2");

    await render("c2"); // its page is still on its way
    await render("c3"); // the viewer moves on
    expect(text()).toBe("hello assets");

    await act(async () => late.resolve());
    expect(text()).toBe("hello assets");
  });

  it("hands the chat only messages that carry its channel's id, whatever a page held", async () => {
    device.messages.c1 = [held("m1", "c1", "mine"), held("mx", "c2", "from elsewhere", 2)];

    await render("c1");

    expect(text()).toBe("mine");
  });

  it("adds, renames and removes channels as the stream says, in every open client", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());

    await emit({ type: "channel.created", channel: channel("c4", "gear", 3) });
    expect(names()).toEqual(["#general", "#critique", "#assets", "#gear"]);

    await emit({ type: "channel.updated", channel: { ...channel("c2", "reviews", 1) } });
    expect(names()).toEqual(["#general", "#reviews", "#assets", "#gear"]);

    await emit({ type: "channel.updated", channel: channel("c4", "gear", 0) });
    expect(names()).toEqual(["#general", "#gear", "#reviews", "#assets"]);

    await emit({ type: "channel.deleted", channel: channel("c3", "assets", 2) });
    expect(names()).toEqual(["#general", "#gear", "#reviews"]);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("moves the viewer to the first channel left when the one on show is deleted", async () => {
    await render("c2");
    await act(async () => FakeEventSource.latest.open());

    await emit({ type: "channel.deleted", channel: channel("c2", "critique", 1) });

    expect(router.replace).toHaveBeenCalledWith("/en/servers/s1/c1");
  });

  it("opens the channel below with Alt + Down and the one above with Alt + Up, and stops at the ends", async () => {
    await render("c2");

    await altKey("ArrowDown");
    expect(router.push).toHaveBeenLastCalledWith("/en/servers/s1/c3");
    // The channel below shows at once, before its page has answered, so the next key moves on from it
    await altKey("ArrowUp");
    expect(router.push).toHaveBeenLastCalledWith("/en/servers/s1/c2");
    await altKey("ArrowUp");
    expect(router.push).toHaveBeenLastCalledWith("/en/servers/s1/c1");

    router.push.mockClear();
    await render("c3");
    await altKey("ArrowDown");
    expect(router.push).not.toHaveBeenCalled();

    await render("c1");
    await altKey("ArrowUp");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("leaves Alt + arrow to a channel name that is being typed", async () => {
    await render("c1", null);
    const field = document.createElement("input");
    field.setAttribute("data-channel-field", "");
    container.appendChild(field);

    await altKey("ArrowDown", field);

    expect(router.push).not.toHaveBeenCalled();
  });

  it("ignores the arrows without Alt", async () => {
    await render("c1");
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    expect(router.push).not.toHaveBeenCalled();
  });

  it("says so when a server has no channel at all, and opens the first one that appears", async () => {
    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ channels: [] }) }));
    await act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <ServerWorkspace serverId="s1" header={<h1>Crew</h1>} initialChannels={[]} channelId={null} currentMember={me} isRestricted={false} initialMembers={[]} initialUnread={{}} sealed={device.sealed} />
          </DebugProvider>
        </I18nProvider>,
      ),
    );
    await act(async () => FakeEventSource.latest.open());
    expect(container.textContent).toContain("No channels yet");

    await emit({ type: "channel.created", channel: channel("c9", "general", 0) });

    expect(router.replace).toHaveBeenCalledWith("/en/servers/s1/c9");
  });
});
