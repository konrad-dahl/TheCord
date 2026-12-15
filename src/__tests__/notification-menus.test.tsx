// The settings in the menus, in the browser: the server's button in its header and the Notifications item of a channel's
// menu, for every member (a guest has no other item). A choice is sent to the account (PUT /api/servers/[id]/notifications),
// the marks on the channel list follow what the server answers, and the same words appear in Swedish. A refusal says so.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DirectProvider from "@/components/direct/DirectProvider";
import ChannelList from "@/components/chat/ChannelList";
import ServerNotificationButton from "@/components/notifications/ServerNotificationButton";
import { ServerNotificationsProvider, useServerNotificationState } from "@/components/notifications/ServerNotifications";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { ServerSettings } from "@/lib/notification-levels";
import type { DirectEvent } from "@/lib/realtime/direct";
import type { RealtimeChannel } from "@/lib/realtime/bus";
import type { UnreadMap } from "@/lib/realtime/unread";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const channel = (id: string, name: string, position: number): RealtimeChannel => ({
  id,
  name,
  position,
  isPrivate: false,
  serverId: "s1",
  createdAt: "2026-12-14T09:00:00.000Z",
});
class FakeEventSource {
  static instances: FakeEventSource[] = [];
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
  emit(event: DirectEvent) {
    for (const listener of this.listeners.get(event.type) ?? []) listener({ data: JSON.stringify(event) });
  }
}

const channels = [channel("c1", "general", 0), channel("c2", "critique", 1)];

function Harness({ initial, unread, onChanged }: { initial: ServerSettings; unread?: UnreadMap; onChanged: () => void }) {
  const state = useServerNotificationState("s1", initial, onChanged);
  return (
    <ServerNotificationsProvider value={state}>
      <ServerNotificationButton />
      <ChannelList serverId="s1" channels={channels} activeId="c1" isOwner={false} onChange={vi.fn()} unread={unread} />
    </ServerNotificationsProvider>
  );
}

describe("the notification menus", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;
  const onChanged = vi.fn();
  /** What the server answers a PUT with: it applies the change to the settings it holds. */
  let held: ServerSettings;

  async function mount(initial: ServerSettings = { server: null, channels: {} }, lang: Lang = "en", unread?: UnreadMap) {
    held = structuredClone(initial);
    await act(async () =>
      root.render(
        <I18nProvider lang={lang}>
          <DebugProvider>
            <Harness initial={initial} unread={unread} onChanged={onChanged} />
          </DebugProvider>
        </I18nProvider>,
      ),
    );
  }

  const click = (el: Element | null | undefined) => act(async () => void (el as HTMLElement).click());
  const byText = (text: string, within: ParentNode = container) =>
    [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim().startsWith(text));
  /** A button of the open channel menu: the server's own button sits above the list and has words of its own. */
  const inMenu = (text: string) => byText(text, container.querySelector("[role=menu]") ?? container);
  const trigger = (name: string) => container.querySelector<HTMLButtonElement>(`button[data-channel-menu-trigger="${name}"]`)!;
  const chosen = () => [...container.querySelectorAll("[aria-checked='true']")].map((b) => b.querySelector(".notify-choice-label")!.textContent);
  const puts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT").map(([path, init]) => [path, JSON.parse(init.body)]);

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock = vi.fn(async (_path: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const { channelId, level } = JSON.parse(init.body as string);
        if (channelId === null) held.server = level;
        else if (level === null) delete held.channels[channelId];
        else held.channels[channelId] = level;
      }
      return new Response(JSON.stringify({ settings: held, total: 0 }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  describe("the server's button", () => {
    it("names the current choice, and opens the three, with all messages marked when nothing was chosen", async () => {
      await mount();
      const button = byText("Notifications:")!;
      expect(button.textContent!.trim()).toBe("Notifications: All messages");
      expect(button.getAttribute("aria-expanded")).toBe("false");

      await click(button);
      expect(button.getAttribute("aria-expanded")).toBe("true");
      const group = container.querySelector("[role=radiogroup]")!;
      expect(group.getAttribute("aria-label")).toBe("Notifications for this server");
      expect([...group.querySelectorAll("[role=radio]")].map((b) => b.querySelector(".notify-choice-label")!.textContent)).toEqual([
        "All messages",
        "Mentions only",
        "Muted",
      ]);
      expect(chosen()).toEqual(["All messages"]);
    });

    it("sends the choice to the account for the whole server, and takes what the server answers", async () => {
      await mount();
      await click(byText("Notifications:"));
      await click(byText("Muted"));

      expect(puts()).toEqual([["/api/servers/s1/notifications", { channelId: null, level: "MUTED" }]]);
      expect(byText("Notifications:")!.textContent!.trim()).toBe("Notifications: Muted");
      expect(chosen()).toEqual(["Muted"]);
      // The channel list reads the server's choice: both channels follow it
      expect(container.querySelectorAll(".channel-item.is-muted")).toHaveLength(2);
      // What is unread is asked for again, since the level decides what counts
      expect(onChanged).toHaveBeenCalledTimes(1);
    });

    it("shows what the account already holds, in Swedish", async () => {
      await mount({ server: "MENTIONS", channels: {} }, "sv");
      expect(byText("Aviseringar:")!.textContent!.trim()).toBe("Aviseringar: Bara omnämnanden");
      await click(byText("Aviseringar:"));
      expect(chosen()).toEqual(["Bara omnämnanden"]);
      expect(container.querySelector("[role=radiogroup]")!.getAttribute("aria-label")).toBe("Aviseringar för den här servern");
    });

    it("says so, and keeps the choice it had, when the account refuses", async () => {
      await mount();
      fetchMock.mockImplementation(async () => new Response("{}", { status: 500 }));
      await click(byText("Notifications:"));
      await click(byText("Muted"));
      expect(container.querySelector("[role=alert]")!.textContent).toBe("Could not save the setting. Try again.");
      expect(chosen()).toEqual(["All messages"]);
      expect(onChanged).not.toHaveBeenCalled();
    });
  });

  describe("a channel's menu", () => {
    it("holds the notification item for a guest, naming the level the channel follows", async () => {
      await mount({ server: null, channels: { c2: "MENTIONS" } });
      await click(trigger("c1"));
      expect([...container.querySelectorAll("[role=menuitem]")].map((b) => b.textContent)).toEqual(["Notifications: All messages"]);
      await click(trigger("c2"));
      expect([...container.querySelectorAll("[role=menuitem]")].map((b) => b.textContent)).toEqual(["Notifications: Mentions only"]);
    });

    it("offers following the server and the three levels, with the one that is set marked", async () => {
      await mount({ server: "MUTED", channels: {} });
      await click(trigger("c1"));
      await click(inMenu("Notifications: Muted"));
      const group = container.querySelector("[role=menu] [role=group]")!;
      expect(group.getAttribute("aria-label")).toBe("Notifications for #general");
      expect([...group.querySelectorAll("[role=menuitemradio]")].map((b) => b.querySelector(".notify-choice-label")!.textContent)).toEqual([
        "Follow the server (Muted)",
        "All messages",
        "Mentions only",
        "Muted",
      ]);
      expect(chosen()).toEqual(["Follow the server (Muted)"]);
    });

    it("sends a channel's own level, closes the menu, and marks the channel", async () => {
      await mount();
      await click(trigger("c2"));
      await click(inMenu("Notifications: All messages"));
      await click(inMenu("Muted"));

      expect(puts()).toEqual([["/api/servers/s1/notifications", { channelId: "c2", level: "MUTED" }]]);
      expect(container.querySelector("[role=menu]")).toBeNull();
      const items = [...container.querySelectorAll(".channel-item")];
      expect(items[1].classList.contains("is-muted")).toBe(true);
      expect(items[0].classList.contains("is-muted")).toBe(false);
      expect(items[1].querySelector(".sr-only")!.textContent).toBe("muted");
      expect(onChanged).toHaveBeenCalledTimes(1);
    });

    it("marks a mentions-only channel for the eye and the screen reader, without dimming it", async () => {
      await mount({ server: null, channels: { c1: "MENTIONS" } });
      const item = container.querySelector(".channel-item")!;
      expect(item.classList.contains("is-muted")).toBe(false);
      expect(item.querySelector(".channel-level")).not.toBeNull();
      expect(item.querySelector(".sr-only")!.textContent).toBe("mentions only");
    });

    it("clears the channel's own level with follow the server", async () => {
      await mount({ server: "MENTIONS", channels: { c1: "ALL" } });
      await click(trigger("c1"));
      await click(inMenu("Notifications: All messages"));
      await click(inMenu("Follow the server"));
      expect(puts()).toEqual([["/api/servers/s1/notifications", { channelId: "c1", level: null }]]);
      expect(container.querySelector(".channel-item .channel-level")).not.toBeNull(); // c1 now follows mentions only
    });

    it("goes back to the menu, and says so when the account refuses", async () => {
      await mount();
      await click(trigger("c1"));
      await click(inMenu("Notifications: All messages"));
      await click(inMenu("Back"));
      expect(inMenu("Notifications: All messages")).toBeDefined();

      await click(inMenu("Notifications: All messages"));
      fetchMock.mockImplementation(async () => new Response("{}", { status: 404 }));
      await click(inMenu("Muted"));
      expect(container.querySelector("[role=alert]")!.textContent).toBe("Could not save the setting. Try again.");
      expect(container.querySelector("[role=menu]")).not.toBeNull();
    });

    it("follows a change made on another device, which arrives on the person's own stream", async () => {
      vi.stubGlobal("EventSource", FakeEventSource);
      FakeEventSource.instances = [];
      held = { server: null, channels: {} };
      await act(async () =>
        root.render(
          <I18nProvider lang="en">
            <DirectProvider initialUnread={0}>
              <DebugProvider>
                <Harness initial={held} onChanged={onChanged} />
              </DebugProvider>
            </DirectProvider>
          </I18nProvider>,
        ),
      );
      expect(container.querySelectorAll(".channel-item.is-muted")).toHaveLength(0);

      // Another browser muted the server: the account holds it, and this page is told on its stream
      held = { server: "MUTED", channels: {} };
      await act(async () => FakeEventSource.instances.at(-1)!.emit({ type: "notifications.changed", serverId: "s1" }));
      expect(fetchMock.mock.calls.some(([path, init]) => path === "/api/servers/s1/notifications" && init?.method === undefined)).toBe(true);
      expect(container.querySelectorAll(".channel-item.is-muted")).toHaveLength(2);
      expect(byText("Notifications:")!.textContent!.trim()).toBe("Notifications: Muted");
      expect(onChanged).toHaveBeenCalled();

      // A change for another server leaves this one alone
      fetchMock.mockClear();
      await act(async () => FakeEventSource.instances.at(-1)!.emit({ type: "notifications.changed", serverId: "s2" }));
      expect(fetchMock.mock.calls.filter(([path]) => String(path).includes("/notifications"))).toEqual([]);
    });

    it("is in Swedish on the Swedish pages", async () => {
      await mount({ server: null, channels: {} }, "sv");
      await click(trigger("c1"));
      expect(inMenu("Aviseringar: Alla meddelanden")).toBeDefined();
      await click(inMenu("Aviseringar: Alla meddelanden"));
      expect([...container.querySelectorAll("[role=menuitemradio]")].map((b) => b.querySelector(".notify-choice-label")!.textContent)).toEqual([
        "Följ servern (Alla meddelanden)",
        "Alla meddelanden",
        "Bara omnämnanden",
        "Tystad",
      ]);
    });

    it("keeps the marks of a muted channel off the list when the server's answer has nothing unread in it", async () => {
      const unread: UnreadMap = { c1: { unread: false, mentions: 0 }, c2: { unread: false, mentions: 0 } };
      await mount({ server: null, channels: { c2: "MUTED" } }, "en", unread);
      expect(container.querySelector(".unread-dot")).toBeNull();
      expect(container.querySelector(".mention-badge")).toBeNull();
    });
  });
});
