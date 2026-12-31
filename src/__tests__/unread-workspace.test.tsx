// What the workspace does with what the person's device counts as unread: a channel is marked (with a count for the mentions of the
// viewer), read through the person's notification level; the open channel is read once its newest message has been in view in a visible
// tab, and the device is told; a read on another device clears; the tab's title carries the mentions. What counts as a message, a
// mention or a reply is the device's to say (e2ee-channel-messages.test.ts), and nothing here asks the server.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { ServerSettings } from "@/lib/notification-levels";
import type { RealtimeChannel } from "@/lib/realtime/bus";
import type { SealedUnread } from "@/components/chat/sealed";
import { fakeSealed, held } from "./fake-sealed";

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

describe("unread in the workspace", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;
  let device: ReturnType<typeof fakeSealed>;
  let visibility: "visible" | "hidden";

  const render = (initialNotifications?: ServerSettings) =>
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
              initialUnread={{}}
              sealed={device.sealed}
              initialNotifications={initialNotifications}
            />
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  /** The device took in a message of Bob's and says what is unread in its channel now. */
  const arrive = (channelId: string, sequence: number, counts: Partial<SealedUnread>) => {
    device.messages[channelId] = [...(device.messages[channelId] ?? []), held(`m${sequence}`, channelId, "words", sequence, { member: bob, author: bob.user })];
    device.unread[channelId] = { count: 1, mentions: 0, replies: 0, ...counts };
    return act(async () => device.arrive());
  };
  const item = (name: string) => [...container.querySelectorAll("li.channel-item")].find((li) => li.textContent?.includes(name))!;
  const dot = (name: string) => item(name).querySelector(".unread-dot");
  const badge = (name: string) => item(name).querySelector(".mention-badge")?.textContent ?? null;
  const reads = () => device.sealed.markRead.mock.calls;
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
    device = fakeSealed({ c1: [held("m1", "c1", "hello", 1, { member: bob, author: bob.user })], c2: [] });
    FakeEventSource.instances = [];
    fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/members")) return { ok: true, status: 200, json: async () => ({ members: [{ user: me.user }, { user: bob.user }] }) };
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

  it("marks another channel the device counts something unread in, with a number for the mentions of the viewer", async () => {
    await arrive("c2", 2, {});
    expect(dot("critique")).not.toBeNull();
    expect(badge("critique")).toBeNull();

    await arrive("c2", 3, { count: 3, mentions: 2 });
    expect(badge("critique")).toBe("2");
    expect(item("critique").className).toContain("is-unread");
    expect(item("critique").textContent).toContain("Unread messages, 2 mentions");
  });

  it("asks the server for nothing that is unread and tells it of no read", async () => {
    await advance(400);
    await arrive("c2", 2, {});
    expect(fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => /unread|read$|messages/.test(url))).toEqual([]);
  });

  it("has the device mark the open channel read after a short wait, once, and nothing before", async () => {
    await advance(399);
    expect(reads()).toEqual([]);
    await advance(1);
    expect(reads()).toEqual([["c1", 1]]);
    await advance(2000);
    expect(reads()).toHaveLength(1);
  });

  it("reads a message that arrives in the open channel while the viewer is at its end", async () => {
    await advance(400);
    await arrive("c1", 2, { mentions: 1 });
    await advance(400);
    expect(reads()).toEqual([["c1", 1], ["c1", 2]]);
    expect(dot("general")).toBeNull();
    expect(badge("general")).toBeNull();
  });

  it("marks the open channel unread while the viewer is scrolled up, and reads it when they reach the end", async () => {
    await advance(400);
    await act(async () => chat.setAtBottom(false));
    await arrive("c1", 2, { mentions: 1 });
    expect(dot("general")).not.toBeNull();
    expect(badge("general")).toBe("1");
    await advance(1000);
    expect(reads()).toHaveLength(1);

    await act(async () => chat.setAtBottom(true));
    await advance(400);
    expect(reads()).toHaveLength(2);
    expect(dot("general")).toBeNull();
    expect(badge("general")).toBeNull();
  });

  it("reads nothing while the tab is hidden, and reads when it becomes visible", async () => {
    await advance(400);
    await setVisibility("hidden");
    await arrive("c1", 2, {});
    expect(dot("general")).not.toBeNull();
    await advance(1000);
    expect(reads()).toHaveLength(1);

    await setVisibility("visible");
    await advance(400);
    expect(reads()).toHaveLength(2);
    expect(dot("general")).toBeNull();
  });

  it("clears a channel the person read on another device, and keeps what is newer than that read", async () => {
    await arrive("c2", 2, { mentions: 1 });
    expect(badge("critique")).toBe("1");
    // The marker of the other device reached this one, which counts again
    device.unread.c2 = { count: 1, mentions: 0, replies: 0 };
    await act(async () => device.arrive());
    expect(badge("critique")).toBeNull();
    expect(dot("critique")).not.toBeNull();
    delete device.unread.c2;
    await act(async () => device.arrive());
    expect(dot("critique")).toBeNull();
  });

  it("puts the mentions waiting in this server in the tab's title, and takes them out when the page goes", async () => {
    expect(document.title).toBe("TheCord");
    await arrive("c2", 2, { mentions: 1 });
    expect(document.title).toBe("(1) TheCord");
    await act(async () => root.unmount());
    expect(document.title).toBe("TheCord");
    root = createRoot(container);
  });

  describe("under the person's notification settings", () => {
    /** The workspace again, as the page makes it for a person whose account holds these settings. */
    async function renderWith(settings: ServerSettings) {
      await act(async () => root.unmount());
      root = createRoot(container);
      FakeEventSource.instances = [];
      await render(settings);
      await act(async () => void (FakeEventSource.latest.readyState = 1));
      await act(async () => void FakeEventSource.latest.onopen?.());
    }

    it("marks nothing in a muted channel, not even for a mention of the viewer", async () => {
      await renderWith({ server: null, channels: { c2: "MUTED" } });
      await arrive("c2", 2, { count: 2, mentions: 1, replies: 1 });
      expect(dot("critique")).toBeNull();
      expect(badge("critique")).toBeNull();
      expect(item("critique").className).not.toContain("is-unread");
      expect(document.title).toBe("TheCord");
    });

    it("marks a mentions-only channel only for a mention of the viewer or a reply to them", async () => {
      await renderWith({ server: null, channels: { c2: "MENTIONS" } });
      await arrive("c2", 2, {});
      expect(dot("critique")).toBeNull();

      await arrive("c2", 3, { count: 2, replies: 1 });
      expect(dot("critique")).not.toBeNull();
      expect(badge("critique")).toBeNull();

      await arrive("c2", 4, { count: 3, replies: 1, mentions: 1 });
      expect(badge("critique")).toBe("1");
    });

    it("lets a muted server mute the channels that follow it, and a channel's own level win over it", async () => {
      await renderWith({ server: "MUTED", channels: { c2: "ALL" } });
      await act(async () => chat.setAtBottom(false));
      await arrive("c1", 2, {});
      await arrive("c2", 2, {});
      expect(dot("general")).toBeNull();
      expect(dot("critique")).not.toBeNull();
    });
  });
});
