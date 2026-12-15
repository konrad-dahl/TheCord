// The workspace with private channels: what it draws for one (a lock in the list and over the chat), what it does when
// the stream takes one away from the person who has it open, and who gets the menu item that changes who reads a channel.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { RealtimeChannel, WireEvent } from "@/lib/realtime/bus";
import type { MemberRole } from "@prisma/client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/chat/ChatContainer", () => ({
  default: ({ channelId }: { channelId: string }) => <div data-testid="chat" data-channel={channelId} />,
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

const channel = (id: string, name: string, position: number, isPrivate = false): RealtimeChannel => ({
  id,
  name,
  position,
  topic: null,
  isPrivate,
  serverId: "s1",
  createdAt: "2026-12-14T09:00:00.000Z",
});
const channels = [channel("c1", "general", 0), channel("c2", "inner-circle", 1, true), channel("c3", "assets", 2)];
const users = { olga: { id: "olga", name: "Olga" }, mats: { id: "mats", name: "Mats" }, lina: { id: "lina", name: "Lina" } };
const roles: Record<string, MemberRole> = { olga: "OWNER", mats: "MODERATOR", lina: "GUEST" };

describe("ServerWorkspace and private channels", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (channelId: string, as: "olga" | "mats" | "lina" = "lina") =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <ServerWorkspace
              serverId="s1"
              header={<h1>Crew</h1>}
              initialChannels={channels}
              channelId={channelId}
              currentMember={{ id: `member-${as}`, role: roles[as], user: { ...users[as], avatarId: null } }}
              isRestricted={false}
              initialMembers={Object.values(users).map((u) => ({ ...u, avatarId: null }))}
              initialRoles={roles}
              initialUnread={{}}
              otherMentions={0}
            />
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  const emit = (event: WireEvent) => act(async () => FakeEventSource.latest.emit(event));
  const lockedNames = () =>
    [...container.querySelectorAll("li")].filter((li) => li.querySelector(".channel-lock")).map((li) => li.querySelector(".channel-name")!.textContent);
  const names = () => [...container.querySelectorAll("a[data-channel-link]")].map((a) => a.textContent?.replace(/Private channel$/, ""));
  const menuItems = async (name: string) => {
    await act(async () => void (container.querySelector(`button[aria-label="Options for #${name}"]`) as HTMLElement | null)?.click());
    return [...container.querySelectorAll("[role=menuitem]")].map((b) => b.textContent);
  };

  beforeEach(() => {
    router.push.mockClear();
    router.replace.mockClear();
    FakeEventSource.instances = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/members")) {
          return { ok: true, status: 200, json: async () => ({ members: Object.values(users).map((user) => ({ user, role: roles[user.id] })) }) };
        }
        if (url.endsWith("/unread")) return { ok: true, status: 200, json: async () => ({ channels: {} }) };
        if (/\/messages/.test(url)) return { ok: true, status: 200, json: async () => ({ messages: [] }) };
        return { ok: true, status: 200, json: async () => ({ channels }) };
      }),
    );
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

  it("draws a lock on the private channel in the list and over the chat that shows it, and on no other", async () => {
    await render("c2");
    expect(lockedNames()).toEqual(["inner-circle"]);
    expect(container.querySelector(".chat-channel-lock")).not.toBeNull();

    await render("c1");
    expect(container.querySelector(".chat-channel-lock")).toBeNull();
  });

  it("moves the viewer off a private channel the person was taken off, and takes it out of their list", async () => {
    await render("c2");
    await act(async () => FakeEventSource.latest.open());
    await emit({ type: "channel.deleted", channel: channel("c2", "inner-circle", 1, true) });
    expect(router.replace).toHaveBeenCalledWith("/en/servers/s1/c1");
    expect(names()).toEqual(["#general", "#assets"]);
  });

  it("leaves a viewer of another channel where they are when a private one is taken from them", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    await emit({ type: "channel.deleted", channel: channel("c2", "inner-circle", 1, true) });
    expect(router.replace).not.toHaveBeenCalled();
    expect(names()).toEqual(["#general", "#assets"]);
  });

  it("brings a private channel into the list of a person who was let in, with its lock, in its place", async () => {
    await render("c1");
    await act(async () => FakeEventSource.latest.open());
    await emit({ type: "channel.deleted", channel: channel("c2", "inner-circle", 1, true) });
    await emit({ type: "channel.updated", channel: channel("c2", "inner-circle", 1, true) });
    expect(names()).toEqual(["#general", "#inner-circle", "#assets"]);
    expect(lockedNames()).toEqual(["inner-circle"]);
  });

  it("shows a lock the moment a channel is made private, and takes it off when it is made public", async () => {
    await render("c3");
    await act(async () => FakeEventSource.latest.open());
    await emit({ type: "channel.updated", channel: channel("c3", "assets", 2, true) });
    expect(lockedNames()).toEqual(["inner-circle", "assets"]);
    await emit({ type: "channel.updated", channel: channel("c3", "assets", 2, false) });
    expect(lockedNames()).toEqual(["inner-circle"]);
  });

  it("gives a moderator the menu item that changes who reads a channel beside their own notification setting, and nothing else", async () => {
    await render("c1", "mats");
    expect(await menuItems("general")).toEqual(["Notifications: All messages", "Who can read it"]);
  });

  it("gives the owner the item among the rest of the menu", async () => {
    await render("c1", "olga");
    expect(await menuItems("general")).toContain("Who can read it");
  });

  it("gives a guest a menu of their own notification setting only", async () => {
    await render("c1", "lina");
    expect(await menuItems("general")).toEqual(["Notifications: All messages"]);
  });
});
