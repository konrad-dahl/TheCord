// The workspace: one live connection per server that stays open when the viewer opens another channel, a chat that
// shows only its channel's messages, a list of channels that follows the stream, and Alt + Up and Down between channels.
import { act, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { RealtimeChannel, RealtimeMessage, WireEvent } from "@/lib/realtime/bus";
import type { UnreadMap } from "@/lib/realtime/unread";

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

const message = (id: string, channelId: string, content: string, minute = 1): RealtimeMessage => ({
  id,
  clientId: `client-${id}`,
  content,
  status: "SENT",
  sentAt: new Date(Date.UTC(2026, 11, 14, 10, minute)).toISOString(),
  sequence: 1,
  serverId: "s1",
  channelId,
  createdAt: new Date(Date.UTC(2026, 11, 14, 10, minute)).toISOString(),
  member: null,
});

const stored: Record<string, RealtimeMessage[]> = {
  c1: [message("m1", "c1", "hello general")],
  c2: [message("m2", "c2", "hello critique")],
  c3: [],
};

const me = { id: "member-me", role: "GUEST" as const, user: { id: "user-me", name: "Me" } };

describe("ServerWorkspace", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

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
              otherMentions={0}
            />
            {extra}
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  // The server page for another channel's address mounts a new workspace (the key stands for that), and the new one renders before the old is taken down
  const renderAtAddress = (channelId: string, initialUnread: UnreadMap = {}) =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <Fragment key={channelId}>
              <ServerWorkspace
                serverId="s1"
                header={<h1>Crew</h1>}
                initialChannels={channels}
                channelId={channelId}
                currentMember={me}
                isRestricted={false}
                initialMembers={[me.user]}
                initialUnread={initialUnread}
                otherMentions={0}
              />
            </Fragment>
          </DebugProvider>
        </I18nProvider>,
      ),
    );
  /** The next fetch of a channel's messages waits until `slow.resolve` is called, and then answers with `reply`. */
  const slowPage = (channelId: string, reply: RealtimeMessage[]) => {
    const slow: { resolve?: (value: unknown) => void } = {};
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes(`/channels/${channelId}/messages`)) {
        await new Promise((resolve) => (slow.resolve = resolve));
        return { ok: true, status: 200, json: async () => ({ messages: reply }) };
      }
      return { ok: true, status: 200, json: async () => ({ channels }) };
    });
    return slow;
  };

  const text = () => container.querySelector("[data-testid=chat]")?.textContent ?? "";
  const names = () => [...container.querySelectorAll("a[data-channel-link]")].map((a) => a.textContent);
  const emit = (event: WireEvent) => act(async () => FakeEventSource.latest.emit(event));
  const altKey = (key: string, target: EventTarget = window) =>
    act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true })));

  /** The fetch answers: the channel list, and a channel's messages. */
  function answer() {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/members")) return { ok: true, status: 200, json: async () => ({ members: [{ user: me.user }] }) };
      if (url.endsWith("/unread")) return { ok: true, status: 200, json: async () => ({ channels: {} }) };
      const inChannel = /\/channels\/([^/]+)\/messages/.exec(url);
      if (inChannel) return { ok: true, status: 200, json: async () => ({ messages: stored[inChannel[1]] ?? [] }) };
      return { ok: true, status: 200, json: async () => ({ channels }) };
    });
  }

  beforeEach(() => {
    router.push.mockClear();
    router.replace.mockClear();
    FakeEventSource.instances = [];
    fetchMock = vi.fn();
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
    expect(fetchMock.mock.calls.map((c) => c[0])).toContain("/api/servers/s1/channels/c1/messages");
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

    await emit({ type: "message.created", message: message("m3", "c2", "said in critique", 5) });
    expect(text()).toBe("hello general");

    await emit({ type: "message.created", message: message("m4", "c1", "said in general", 6) });
    expect(text()).toBe("hello generalsaid in general");
  });

  it("stays on the same connection when the viewer opens another channel, and shows that channel's messages", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    const stream = FakeEventSource.latest;

    await render("c2");

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(stream.readyState).not.toBe(FakeEventSource.CLOSED);
    expect(fetchMock.mock.calls.map((c) => c[0])).toContain("/api/servers/s1/channels/c2/messages");
    expect(container.querySelector("[data-testid=chat]")!.getAttribute("data-channel")).toBe("c2");
    expect(text()).toBe("hello critique");
    expect(container.querySelector("li.is-active")!.textContent).toContain("critique");

    await emit({ type: "message.created", message: message("m5", "c1", "late one in general", 9) });
    expect(text()).toBe("hello critique");
  });

  it("holds the old channel's messages in place, marked stale, until the new channel's page arrives", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    const slow: { resolve?: (value: unknown) => void } = {};
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/channels/c3/messages")) {
        await new Promise((resolve) => (slow.resolve = resolve));
        return { ok: true, status: 200, json: async () => ({ messages: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ channels }) };
    });

    await render("c3");

    // The chat is never blank, and what it holds is marked as the last channel's, so the list can dim it and ignore the pointer
    expect(text()).toBe("hello general");
    expect(container.querySelector("[data-testid=chat]")!.getAttribute("data-stale")).toBe("true");
    expect(container.querySelector("[data-testid=chat]")!.getAttribute("data-loaded")).toBe("false");

    await act(async () => slow.resolve!(undefined));
    expect(text()).toBe("");
    expect(container.querySelector("[data-testid=chat]")!.getAttribute("data-stale")).toBe("false");
    expect(container.querySelector("[data-testid=chat]")!.getAttribute("data-loaded")).toBe("true");
  });

  it("shows a channel seen a moment ago as it was while its page is fetched again, with no blank", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    await render("c2");
    expect(text()).toBe("hello critique");

    const slow: { resolve?: (value: unknown) => void } = {};
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/channels/c1/messages")) {
        await new Promise((resolve) => (slow.resolve = resolve));
        return { ok: true, status: 200, json: async () => ({ messages: [...stored.c1, message("m6", "c1", "written meanwhile", 7)] }) };
      }
      return { ok: true, status: 200, json: async () => ({ channels }) };
    });

    await render("c1");

    // Back in the channel: its kept messages are drawn at once, as loaded and not dimmed, while the page is still on the way
    const chat = container.querySelector("[data-testid=chat]")!;
    expect(chat.getAttribute("data-channel")).toBe("c1");
    expect(text()).toBe("hello general");
    expect(chat.getAttribute("data-loaded")).toBe("true");
    expect(chat.getAttribute("data-stale")).toBe("false");

    await act(async () => slow.resolve!(undefined));
    expect(text()).toBe("hello generalwritten meanwhile");
  });

  it("shows a seen channel with something unread as it was, dimmed, until its page brings the read marker", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    await render("c2");
    // Something is written in the channel left behind
    await emit({ type: "message.created", message: message("m7", "c1", "new in general", 8) });

    const slow: { resolve?: (value: unknown) => void } = {};
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/channels/c1/messages")) {
        await new Promise((resolve) => (slow.resolve = resolve));
        return { ok: true, status: 200, json: async () => ({ messages: [...stored.c1, message("m7", "c1", "new in general", 8)] }) };
      }
      return { ok: true, status: 200, json: async () => ({ channels }) };
    });

    await render("c1");

    // The channel's own kept messages stand in place (not the channel left, not rows of placeholders) and say they are being refreshed
    const chat = container.querySelector("[data-testid=chat]")!;
    expect(text()).toBe("hello general");
    expect(chat.getAttribute("data-loaded")).toBe("false");
    expect(chat.getAttribute("data-stale")).toBe("true");

    await act(async () => slow.resolve!(undefined));
    expect(text()).toBe("hello generalnew in general");
    expect(chat.getAttribute("data-loaded")).toBe("true");
    expect(chat.getAttribute("data-stale")).toBe("false");
  });

  it("hands the channels it kept to the workspace that the next channel's address mounts, so a seen channel opens as it was", async () => {
    await renderAtAddress("c1");
    await renderAtAddress("c2");
    expect(text()).toBe("hello critique");

    const slow = slowPage("c1", [...stored.c1, message("m6", "c1", "written meanwhile", 7)]);
    await renderAtAddress("c1");

    const chat = container.querySelector("[data-testid=chat]")!;
    expect(chat.getAttribute("data-channel")).toBe("c1");
    expect(text()).toBe("hello general");
    expect(chat.getAttribute("data-loaded")).toBe("true");
    expect(chat.getAttribute("data-stale")).toBe("false");

    await act(async () => slow.resolve!(undefined));
    expect(text()).toBe("hello generalwritten meanwhile");
  });

  it("opens a seen channel with something unread on its own kept messages, dimmed, in the workspace the address mounts", async () => {
    await renderAtAddress("c1");
    await renderAtAddress("c2");

    const slow = slowPage("c1", [...stored.c1, message("m7", "c1", "new in general", 8)]);
    await renderAtAddress("c1", { c1: { unread: true, mentions: 0 } });

    const chat = container.querySelector("[data-testid=chat]")!;
    expect(text()).toBe("hello general");
    expect(chat.getAttribute("data-loaded")).toBe("false");
    expect(chat.getAttribute("data-stale")).toBe("true");

    await act(async () => slow.resolve!(undefined));
    expect(text()).toBe("hello generalnew in general");
    expect(chat.getAttribute("data-loaded")).toBe("true");
    expect(chat.getAttribute("data-stale")).toBe("false");
  });

  it("opens a channel with something unread as loaded, with its read marker, when its page had arrived before its address mounted the workspace", async () => {
    await renderAtAddress("c1");
    await renderAtAddress("c2");
    // c1 now has news; the tap shows it, and its page (with the read marker) arrives before the address does
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/channels/c1/messages")) {
        return { ok: true, status: 200, json: async () => ({ messages: [...stored.c1, message("m8", "c1", "news in general", 9)], readAt: "2026-12-14T10:01:30.000Z" }) };
      }
      return { ok: true, status: 200, json: async () => ({ channels }) };
    });
    await altKey("ArrowUp");
    expect(router.push).toHaveBeenCalled();
    expect(text()).toBe("hello generalnews in general");

    await renderAtAddress("c1", { c1: { unread: true, mentions: 0 } });
    const chat = container.querySelector("[data-testid=chat]")!;
    expect(chat.getAttribute("data-loaded")).toBe("true");
    expect(chat.getAttribute("data-stale")).toBe("false");
    expect(text()).toBe("hello generalnews in general");
  });

  it("opens a channel not seen yet on the messages the last workspace had in view, dimmed, and never blank", async () => {
    await renderAtAddress("c1");
    const slow = slowPage("c2", stored.c2);
    await renderAtAddress("c2");

    const chat = container.querySelector("[data-testid=chat]")!;
    expect(chat.getAttribute("data-channel")).toBe("c2");
    expect(text()).toBe("hello general");
    expect(chat.getAttribute("data-stale")).toBe("true");

    await act(async () => slow.resolve!(undefined));
    expect(text()).toBe("hello critique");
    expect(chat.getAttribute("data-stale")).toBe("false");
  });

  it("never shows one channel's messages under another's name when the viewer goes back and forth between three channels", async () => {
    await renderAtAddress("c1");
    await renderAtAddress("c2");
    await renderAtAddress("c3");
    const order = ["c1", "c3", "c2", "c1", "c2", "c3", "c1"];
    const content: Record<string, string> = { c1: "hello general", c2: "hello critique", c3: "" };
    for (const id of order) {
      await renderAtAddress(id);
      const chat = container.querySelector("[data-testid=chat]")!;
      expect(chat.getAttribute("data-channel")).toBe(id);
      // Loaded means its own messages and nothing else; a channel held in place says so
      if (chat.getAttribute("data-loaded") === "true") expect(text()).toBe(content[id]);
    }
  });

  it("drops a page that arrives after the viewer moved on to another channel", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    answer();
    const late: { resolve?: (value: unknown) => void } = {};
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/channels/c2/messages")) {
        await new Promise((resolve) => (late.resolve = resolve));
        return { ok: true, status: 200, json: async () => ({ messages: stored.c2 }) };
      }
      if (url.includes("/channels/c3/messages")) return { ok: true, status: 200, json: async () => ({ messages: [message("m9", "c3", "hello assets")] }) };
      return { ok: true, status: 200, json: async () => ({ channels }) };
    });

    await render("c2"); // its page is still on its way
    await render("c3"); // the viewer moves on
    expect(text()).toBe("hello assets");

    await act(async () => late.resolve!(undefined));
    expect(text()).toBe("hello assets");
  });

  it("hands the chat only messages that carry its channel's id, whatever a page held", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/channels/c1/messages")) {
        return { ok: true, status: 200, json: async () => ({ messages: [message("m1", "c1", "mine"), message("mx", "c2", "from elsewhere", 2)] }) };
      }
      return { ok: true, status: 200, json: async () => ({ channels }) };
    });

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
    stored.c9 = [];
    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ channels: [] }) }));
    await act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <ServerWorkspace serverId="s1" header={<h1>Crew</h1>} initialChannels={[]} channelId={null} currentMember={me} isRestricted={false} initialMembers={[]} initialUnread={{}} otherMentions={0} />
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
