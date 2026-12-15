// What the workspace does with unread: a message from someone else marks its channel (and counts a mention of the
// viewer) unless the viewer is looking at the channel's newest message in a visible tab, in which case it posts the
// read; a read from another device clears; the tab's title carries the mention total.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { ServerSettings } from "@/lib/notification-levels";
import type { RealtimeChannel, RealtimeMessage, WireEvent } from "@/lib/realtime/bus";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

// The chat is covered elsewhere; here it hands the workspace's scroll signal to the test.
const chat: { setAtBottom: (atBottom: boolean) => void } = { setAtBottom: () => {} };
vi.mock("@/components/chat/ChatContainer", () => ({
  default: ({ onAtBottomChange }: { onAtBottomChange: (atBottom: boolean) => void }) => {
    chat.setAtBottom = onAtBottomChange;
    return <div data-testid="chat" />;
  },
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
  close() {}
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
const channels = [channel("c1", "general", 0), channel("c2", "critique", 1)];
const me = { id: "member-me", role: "GUEST" as const, user: { id: "u-me", name: "Me" } };
const bob = { id: "member-bob", role: "GUEST" as const, user: { id: "u-bob", name: "Bob" } };

const message = (id: string, channelId: string, content: string, from = bob): RealtimeMessage => ({
  id,
  clientId: `client-${id}`,
  content,
  status: "SENT",
  sentAt: "2026-12-14T10:00:00.000Z",
  sequence: 1,
  serverId: "s1",
  channelId,
  createdAt: "2026-12-14T10:00:00.000Z",
  member: from,
});

describe("unread in the workspace", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;
  let serverUnread: Record<string, { unread: boolean; mentions: number }>;
  let visibility: "visible" | "hidden";

  const render = (otherMentions = 0, initialUnread = {}, initialNotifications?: ServerSettings) =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <ServerWorkspace
              serverId="s1"
              header={<h1>Crew</h1>}
              initialChannels={channels}
              channelId="c1"
              currentMember={me}
              isRestricted={false}
              initialMembers={[me.user, bob.user]}
              initialUnread={initialUnread}
              initialNotifications={initialNotifications}
              otherMentions={otherMentions}
            />
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  const emit = (event: WireEvent) => act(async () => FakeEventSource.latest.emit(event));
  const item = (name: string) => [...container.querySelectorAll("li.channel-item")].find((li) => li.textContent?.includes(name))!;
  const dot = (name: string) => item(name).querySelector(".unread-dot");
  const badge = (name: string) => item(name).querySelector(".mention-badge")?.textContent ?? null;
  const readCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/read"));
  const advance = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  const setVisibility = (state: "visible" | "hidden") =>
    act(async () => {
      visibility = state;
      document.dispatchEvent(new Event("visibilitychange"));
    });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    visibility = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    document.title = "TheCord";
    serverUnread = {};
    FakeEventSource.instances = [];
    fetchMock = vi.fn(async (url: string, init?: { method?: string }) => {
      if (url.endsWith("/read")) return { ok: true, status: 200, json: async () => ({}) };
      if (url.endsWith("/members")) return { ok: true, status: 200, json: async () => ({ members: [{ user: me.user }, { user: bob.user }] }) };
      if (url.endsWith("/unread")) return { ok: true, status: 200, json: async () => ({ channels: serverUnread }) };
      if (url.includes("/messages")) return { ok: true, status: 200, json: async () => ({ messages: [message("m1", "c1", "hello")] }) };
      void init;
      return { ok: true, status: 200, json: async () => ({ channels }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("EventSource", FakeEventSource);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await render();
    await act(async () => void (FakeEventSource.latest.readyState = 1));
    await act(async () => void FakeEventSource.latest.onopen?.());
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("marks another channel unread when someone else writes in it, with a mention count for a mention of the viewer", async () => {
    await emit({ type: "message.created", message: message("m2", "c2", "plain") });
    expect(dot("critique")).not.toBeNull();
    expect(badge("critique")).toBeNull();

    await emit({ type: "message.created", message: message("m3", "c2", "hi <@u-me>") });
    await emit({ type: "message.created", message: message("m4", "c2", "<@u-me> again") });
    expect(badge("critique")).toBe("2");
    expect(item("critique").className).toContain("is-unread");
    expect(item("critique").textContent).toContain("Unread messages, 2 mentions");
  });

  it("counts a message that arrives twice once", async () => {
    const event: WireEvent = { type: "message.created", message: message("m2", "c2", "<@u-me>") };
    await emit(event);
    await emit(event);
    expect(badge("critique")).toBe("1");
  });

  it("never marks the viewer's own message", async () => {
    await emit({ type: "message.created", message: message("m2", "c2", "mine <@u-me>", me) });
    expect(dot("critique")).toBeNull();
    expect(item("critique").className).not.toContain("is-unread");
  });

  it("posts the read of the open channel after a short wait, once, and sends nothing before", async () => {
    await advance(399);
    expect(readCalls()).toHaveLength(0);
    await advance(1);
    expect(readCalls()).toHaveLength(1);
    const [url, init] = readCalls()[0];
    expect(url).toBe("/api/servers/s1/channels/c1/read");
    expect(JSON.parse(init.body)).toEqual({ upTo: "m1" });

    await advance(2000);
    expect(readCalls()).toHaveLength(1);
  });

  it("reads a message that arrives in the open channel while the viewer is at its end, and does not mark it", async () => {
    await advance(400);
    await emit({ type: "message.created", message: message("m2", "c1", "<@u-me> now") });
    expect(dot("general")).toBeNull();
    await advance(400);
    expect(readCalls().map(([, init]) => JSON.parse(init.body).upTo)).toEqual(["m1", "m2"]);
  });

  it("marks the open channel unread while the viewer is scrolled up, and reads it when they reach the end", async () => {
    await advance(400);
    await act(async () => chat.setAtBottom(false));
    await emit({ type: "message.created", message: message("m2", "c1", "<@u-me> up here") });
    expect(dot("general")).not.toBeNull();
    expect(badge("general")).toBe("1");
    await advance(1000);
    expect(readCalls()).toHaveLength(1);

    await act(async () => chat.setAtBottom(true));
    await advance(400);
    expect(readCalls()).toHaveLength(2);
    expect(dot("general")).toBeNull();
    expect(badge("general")).toBeNull();
  });

  it("reads nothing while the tab is hidden, and reads when it becomes visible", async () => {
    await advance(400);
    await setVisibility("hidden");
    await emit({ type: "message.created", message: message("m2", "c1", "while away") });
    expect(dot("general")).not.toBeNull();
    await advance(1000);
    expect(readCalls()).toHaveLength(1);

    await setVisibility("visible");
    await advance(400);
    expect(readCalls()).toHaveLength(2);
    expect(dot("general")).toBeNull();
  });

  it("clears a channel when the stream says it was read, asking the server what is left", async () => {
    await emit({ type: "message.created", message: message("m2", "c2", "<@u-me>") });
    expect(badge("critique")).toBe("1");

    // Another device read it; the server's answer is the truth
    serverUnread = { c1: { unread: false, mentions: 0 }, c2: { unread: false, mentions: 0 } };
    await emit({ type: "channel.read", channelId: "c2", lastReadAt: "2026-12-14T10:00:00.000Z" });
    expect(dot("critique")).toBeNull();
    expect(badge("critique")).toBeNull();

    // A message newer than that read stays unread: the server says so
    serverUnread = { c1: { unread: false, mentions: 0 }, c2: { unread: true, mentions: 0 } };
    await emit({ type: "channel.read", channelId: "c2", lastReadAt: "2026-12-14T10:00:00.000Z" });
    expect(dot("critique")).not.toBeNull();
  });

  it("puts the mention total, this server's and the others', in the tab's title", async () => {
    expect(document.title).toBe("TheCord");
    await emit({ type: "message.created", message: message("m2", "c2", "<@u-me>") });
    expect(document.title).toBe("(1) TheCord");

    await act(async () => root.unmount());
    expect(document.title).toBe("TheCord");
    root = createRoot(container);
    // The page was made with one mention here and two in other servers; the first fetch confirms the same
    serverUnread = { c2: { unread: true, mentions: 1 } };
    await render(2, { c2: { unread: true, mentions: 1 } });
    await act(async () => void FakeEventSource.latest.onopen?.());
    expect(document.title).toBe("(3) TheCord");
  });

  describe("under the person's notification settings", () => {
    /** The workspace again, as the page makes it for a person whose account holds these settings. */
    async function renderWith(settings: ServerSettings) {
      await act(async () => root.unmount());
      root = createRoot(container);
      FakeEventSource.instances = [];
      await render(0, {}, settings);
      await act(async () => void (FakeEventSource.latest.readyState = 1));
      await act(async () => void FakeEventSource.latest.onopen?.());
    }
    const replyTo = (author: typeof me): RealtimeMessage => ({
      ...message("m-reply", "c2", "an answer"),
      replyToId: "mine",
      replyTo: { id: "mine", excerpt: "my question", author: { ...author.user, avatarId: null } },
    });

    it("marks nothing in a muted channel, not even for a mention of the viewer", async () => {
      await renderWith({ server: null, channels: { c2: "MUTED" } });
      await emit({ type: "message.created", message: message("m2", "c2", "plain") });
      await emit({ type: "message.created", message: message("m3", "c2", "hi <@u-me>") });
      expect(dot("critique")).toBeNull();
      expect(badge("critique")).toBeNull();
      expect(item("critique").className).not.toContain("is-unread");
      expect(document.title).toBe("TheCord");
    });

    it("marks a mentions-only channel only for a mention of the viewer or a reply to them", async () => {
      await renderWith({ server: null, channels: { c2: "MENTIONS" } });
      await emit({ type: "message.created", message: message("m2", "c2", "plain") });
      expect(dot("critique")).toBeNull();

      await emit({ type: "message.created", message: replyTo(me) });
      expect(dot("critique")).not.toBeNull();
      expect(badge("critique")).toBeNull();

      await emit({ type: "message.created", message: message("m3", "c2", "<@u-me> look") });
      expect(badge("critique")).toBe("1");
    });

    it("lets a muted server mute the channels that follow it, and a channel's own level win over it", async () => {
      await renderWith({ server: "MUTED", channels: { c2: "ALL" } });
      await emit({ type: "message.created", message: message("m2", "c1", "plain in the muted one") });
      await emit({ type: "message.created", message: message("m3", "c2", "plain in the one with its own level") });
      expect(dot("general")).toBeNull();
      expect(dot("critique")).not.toBeNull();
    });

  });
});
