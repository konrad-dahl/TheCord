// The browser's side of presence and typing, drawn with the real components in jsdom: the typing line in its three
// forms under the composer, its six-second expiry and the person's message ending it, the signal the composer sends
// (once per interval, only to someone who may post), the dots and the grouping in the member list, and the tab telling
// the server when it comes to the front or goes to the back.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import MembersList from "@/components/chat/MembersList";
import MessageInput from "@/components/chat/MessageInput";
import ChatContainer from "@/components/chat/ChatContainer";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { WireEvent } from "@/lib/realtime/bus";
import { TYPING_EXPIRES_MS, TYPING_INTERVAL_MS } from "@/lib/realtime/typing";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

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

const me = { id: "member-me", role: "GUEST" as const, user: { id: "u-me", name: "Me" } };
const people = [
  me.user,
  { id: "u-anna", name: "Anna" },
  { id: "u-bo", name: "Bo" },
  { id: "u-cleo", name: "Cleo" },
];
const channel = { id: "c1", name: "general", position: 0, serverId: "s1", createdAt: "2026-12-14T09:00:00.000Z" };

describe("the typing line and the dots, driven by the stream", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  const render = (lang: Lang = "en") =>
    act(async () =>
      root.render(
        <I18nProvider lang={lang}>
          <DebugProvider>
            <PresenceProvider>
              <ServerWorkspace
                serverId="s1"
                header={<h1>Crew</h1>}
                initialChannels={[channel]}
                channelId="c1"
                currentMember={me}
                isRestricted={false}
                initialMembers={people}
                initialUnread={{}}
                otherMentions={0}
              />
              <MembersList
                members={people.map((user, i) => ({ id: `m${i}`, role: i === 0 ? ("OWNER" as const) : ("GUEST" as const), user }))}
                currentUserId="u-me"
                currentUserRole="OWNER"
                serverId="s1"
              />
            </PresenceProvider>
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  const emit = (event: WireEvent) => act(async () => FakeEventSource.latest.emit(event));
  const typingEvent = (userId: string, channelId = "c1"): WireEvent => ({ type: "typing", channelId, userId });
  const line = () => container.querySelector(".typing-line")!.textContent;
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const dots = () =>
    Object.fromEntries(
      [...container.querySelectorAll(".member-item")].map((item) => [
        item.querySelector(".member-name")!.textContent,
        item.querySelector(".presence-dot")!.getAttribute("aria-label"),
      ]),
    );
  const order = (groupLabel: string) =>
    [...[...container.querySelectorAll(".member-group")].find((g) => g.querySelector(".member-group-label")!.textContent!.includes(groupLabel))!.querySelectorAll(".member-name")].map(
      (n) => n.textContent,
    );

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    FakeEventSource.instances = [];
    // jsdom has no scrolling: the list scrolls to a new message
    Element.prototype.scrollTo = () => {};
    fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/members")) return { ok: true, status: 200, json: async () => ({ members: people.map((user) => ({ user })) }) };
      if (url.endsWith("/unread")) return { ok: true, status: 200, json: async () => ({ channels: {} }) };
      if (url.includes("/messages")) return { ok: true, status: 200, json: async () => ({ messages: [] }) };
      if (url.endsWith("/api/presence")) return { ok: true, status: 204, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ channels: [channel] }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("EventSource", FakeEventSource);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await render();
    await act(async () => FakeEventSource.latest.open());
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("shows nothing under the composer while nobody is typing, and keeps the line's place", () => {
    expect(line()).toBe("");
    expect(container.querySelector(".typing-line")!.getAttribute("role")).toBe("status");
  });

  it("shows one name, then two, then several people, as the signals come", async () => {
    await emit(typingEvent("u-anna"));
    expect(line()).toBe("Anna is typing…");
    await emit(typingEvent("u-bo"));
    expect(line()).toBe("Anna and Bo are typing…");
    await emit(typingEvent("u-cleo"));
    expect(line()).toBe("Several people are typing…");
  });

  it("is in Swedish too", async () => {
    await act(async () => root.unmount());
    root = createRoot(container);
    await render("sv");
    await act(async () => FakeEventSource.latest.open());
    await emit(typingEvent("u-anna"));
    expect(line()).toBe("Anna skriver…");
    await emit(typingEvent("u-bo"));
    expect(line()).toBe("Anna och Bo skriver…");
    await emit(typingEvent("u-cleo"));
    expect(line()).toBe("Flera personer skriver…");
  });

  it("drops a name six seconds after its last signal", async () => {
    await emit(typingEvent("u-anna"));
    await advance(TYPING_EXPIRES_MS - 1);
    expect(line()).toBe("Anna is typing…");
    await advance(2);
    expect(line()).toBe("");
  });

  it("keeps a name while the signals keep coming, and drops it six seconds after the last one", async () => {
    await emit(typingEvent("u-anna"));
    await advance(4000);
    await emit(typingEvent("u-anna"));
    await advance(4000);
    expect(line()).toBe("Anna is typing…");
    await advance(2100);
    expect(line()).toBe("");
  });

  it("drops one of two names on its own time", async () => {
    await emit(typingEvent("u-anna"));
    await advance(3000);
    await emit(typingEvent("u-bo"));
    expect(line()).toBe("Anna and Bo are typing…");
    await advance(3100);
    expect(line()).toBe("Bo is typing…");
  });

  it("drops a name at once when that person's message arrives", async () => {
    await emit(typingEvent("u-anna"));
    await emit(typingEvent("u-bo"));
    await emit({
      type: "message.created",
      message: {
        id: "m1",
        clientId: "k1",
        content: "hello",
        status: "SENT",
        sentAt: "2026-12-14T10:00:00.000Z",
        sequence: 1,
        serverId: "s1",
        channelId: "c1",
        createdAt: "2026-12-14T10:00:00.000Z",
        member: { id: "m1", role: "GUEST", user: { id: "u-anna", name: "Anna" } },
        replyToId: null,
        replyToDeleted: false,
        replyTo: null,
        editedAt: null,
        reactions: [],
      },
    });
    expect(line()).toBe("Bo is typing…");
  });

  it("ignores the viewer's own signal, someone who is not a member, and typing in another channel", async () => {
    await emit(typingEvent("u-me"));
    await emit(typingEvent("u-stranger"));
    await emit(typingEvent("u-anna", "c2"));
    expect(line()).toBe("");
  });

  it("starts every member offline, and moves a dot when the stream says so", async () => {
    expect(dots()).toEqual({ Me: "Offline", Anna: "Offline", Bo: "Offline", Cleo: "Offline" });

    await emit({ type: "presence.changed", userId: "u-anna", state: "online" });
    await emit({ type: "presence.changed", userId: "u-bo", state: "idle" });
    expect(dots()).toEqual({ Me: "Offline", Anna: "Online", Bo: "Idle", Cleo: "Offline" });

    await emit({ type: "presence.changed", userId: "u-anna", state: "offline" });
    expect(dots().Anna).toBe("Offline");
  });

  it("puts the people who are online above those who are not, inside each role", async () => {
    expect(order("Guests")).toEqual(["Anna", "Bo", "Cleo"]);

    await emit({ type: "presence.changed", userId: "u-cleo", state: "online" });
    await emit({ type: "presence.changed", userId: "u-bo", state: "idle" });
    expect(order("Guests")).toEqual(["Bo", "Cleo", "Anna"]);

    // a person's role keeps them in their group: the owner stays alone under Owner
    expect(order("Owner")).toEqual(["Me"]);
  });

  it("tells the server which tab is in front when the stream opens and when the tab is hidden or shown", async () => {
    const posts = () =>
      fetchMock.mock.calls
        .filter(([url]) => url === "/api/presence")
        .map(([, init]) => JSON.parse(init.body as string));
    const tab = new URL(FakeEventSource.latest.url, "http://localhost").searchParams.get("tab");

    expect(posts()).toEqual([{ tab, visible: true }]); // sent when the stream opened

    for (const [state, visible] of [["hidden", false], ["visible", true]] as const) {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
      expect(posts().at(-1)).toEqual({ tab, visible });
    }
    expect(posts()).toHaveLength(3);
  });
});

describe("the composer's typing signal", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  function Chat({ role }: { role: "GUEST" | "OWNER" }) {
    return (
      <ChatContainer
        serverId="s1"
        channelId="c1"
        currentMember={{ id: "member-me", role: role as never, user: me.user }}
        isRestricted={role === "GUEST"}
        messages={[]}
        setMessages={() => {}}
        loaded
        hasMoreMessages={false}
        setHasMoreMessages={() => {}}
        reconnecting={false}
        members={people}
        typingNames={[]}
        onAtBottomChange={() => {}}
      />
    );
  }

  const type = (text: string) =>
    act(async () => {
      const field = container.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
      field.setSelectionRange(text.length, text.length);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const signals = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/channels/c1/typing"));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
    fetchMock = vi.fn(async () => ({ ok: true, status: 204, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchMock);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const mount = (role: "GUEST" | "OWNER") =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <Chat role={role} />
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  it("signals on the first keystroke, and then at most once per interval", async () => {
    await mount("OWNER");
    await type("h");
    expect(signals()).toHaveLength(1);
    expect(signals()[0][1]).toMatchObject({ method: "POST" });

    await type("he");
    await type("hel");
    expect(signals()).toHaveLength(1);

    vi.setSystemTime(Date.now() + TYPING_INTERVAL_MS + 200);
    await type("hell");
    expect(signals()).toHaveLength(2);
  });

  it("sends nothing for an emptied box", async () => {
    await mount("OWNER");
    await type("   ");
    expect(signals()).toHaveLength(0);
  });

  it("sends nothing for a guest who may not post", async () => {
    await mount("GUEST");
    expect(container.querySelector("textarea")).toBeNull(); // a read-only notice stands in for the box
    expect(signals()).toHaveLength(0);
  });
});

describe("the typing line on its own", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const draw = (names: string[], node: ReactNode = null) =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <MessageInput userRole="OWNER" isRestricted={false} onSendMessage={async () => {}} members={people} typingNames={names} />
            {node}
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  it("writes the three forms under the box, and keeps one line whatever it says", async () => {
    await draw(["Anna"]);
    expect(container.querySelectorAll(".typing-line")).toHaveLength(1);
    expect(container.querySelector(".typing-line")!.textContent).toBe("Anna is typing…");
    await draw(["Anna", "Bo"]);
    expect(container.querySelector(".typing-line")!.textContent).toBe("Anna and Bo are typing…");
    await draw(["Anna", "Bo", "Cleo"]);
    expect(container.querySelector(".typing-line")!.textContent).toBe("Several people are typing…");
    await draw([]);
    expect(container.querySelectorAll(".typing-line")).toHaveLength(1);
    expect(container.querySelector(".typing-line")!.textContent).toBe("");
  });
});
