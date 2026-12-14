// Browser notifications in the browser: the bridge that raises them from the user stream (when, for what, and what a
// click does), and the settings section that asks for permission and turns a server off. Both languages.
import { act, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DirectProvider from "@/components/direct/DirectProvider";
import NotificationBridge from "@/components/notifications/NotificationBridge";
import NotificationSettings from "@/components/settings/NotificationSettings";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { DirectEvent, DirectMessageWire, MentionWire } from "@/lib/realtime/direct";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/settings" }));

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

class FakeNotification {
  static instances: FakeNotification[] = [];
  static permission: NotificationPermission = "granted";
  static answer: NotificationPermission = "granted";
  static requestPermission = vi.fn(async () => {
    FakeNotification.permission = FakeNotification.answer;
    return FakeNotification.answer;
  });
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(
    readonly title: string,
    readonly options: { body?: string; tag?: string; lang?: string },
  ) {
    FakeNotification.instances.push(this);
  }
}

let visibility: "visible" | "hidden" = "hidden";

const me = "u-me";
const dm = (id: string, over: Partial<DirectMessageWire> = {}): DirectMessageWire => ({
  id,
  clientId: `client-${id}`,
  content: "Are you **free** on Thursday?",
  status: "SENT",
  sentAt: "2026-12-15T10:00:00.000Z",
  sequence: 1,
  conversationId: "conv-9",
  createdAt: "2026-12-15T10:00:00.000Z",
  editedAt: null,
  author: { id: "u-bob", name: "Bob" },
  ...over,
});
const mention = (id: string, over: Partial<MentionWire> = {}): MentionWire => ({
  messageId: id,
  serverId: "srv-1",
  serverName: "Design crew",
  channelId: "chan-2",
  channelName: "critique",
  author: { id: "u-bob", name: "Bob" },
  text: "@Alice look at this",
  ...over,
});

let container: HTMLDivElement;
let root: Root;
let renders = 0;
const fresh = (node: ReactNode) => <Fragment key={++renders}>{node}</Fragment>;
const answer = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));

beforeEach(() => {
  vi.clearAllMocks();
  FakeEventSource.instances = [];
  FakeNotification.instances = [];
  FakeNotification.permission = "granted";
  FakeNotification.answer = "granted";
  visibility = "hidden";
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("Notification", FakeNotification);
  vi.stubGlobal("fetch", vi.fn(() => answer({ total: 0 })));
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  window.focus = vi.fn();
  localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  localStorage.clear();
  // Back to the browser's own getter
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

const servers = [
  { id: "srv-1", name: "Design crew" },
  { id: "srv-2", name: "Book club" },
];

/** The bridge on the user stream, with the settings beside it when asked: what a signed-in page has. */
const show = (lang: Lang, withSettings = false) =>
  act(async () =>
    root.render(
      fresh(
        <I18nProvider lang={lang}>
          <DirectProvider initialUnread={0}>
            <NotificationBridge userId={me} />
            {withSettings && <NotificationSettings servers={servers} />}
          </DirectProvider>
        </I18nProvider>,
      ),
    ),
  );

/** The stream opens, then delivers one event. */
const deliver = (event: DirectEvent) =>
  act(async () => {
    FakeEventSource.latest.open();
    FakeEventSource.latest.emit(event);
  });

describe("a direct message in a background tab", () => {
  it("raises a notification with the sender, the plain text and a tag of its own, in English", async () => {
    await show("en");
    await deliver({ type: "dm.created", message: dm("dm-1") });

    expect(FakeNotification.instances).toHaveLength(1);
    const [shown] = FakeNotification.instances;
    expect(shown.title).toBe("Bob sent you a direct message");
    expect(shown.options).toEqual({ body: "Are you free on Thursday?", tag: "dm:dm-1", lang: "en" });
  });

  it("speaks Swedish on the Swedish pages", async () => {
    await show("sv");
    await deliver({ type: "dm.created", message: dm("dm-1") });
    expect(FakeNotification.instances[0].title).toBe("Bob skickade ett direktmeddelande till dig");
    expect(FakeNotification.instances[0].options.lang).toBe("sv");
  });

  it("opens the conversation and brings the window forward when it is clicked", async () => {
    await show("en");
    await deliver({ type: "dm.created", message: dm("dm-1") });
    const [shown] = FakeNotification.instances;

    act(() => shown.onclick!());
    expect(window.focus).toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledWith("/en/messages/conv-9");
    expect(shown.close).toHaveBeenCalled();
  });

  it("opens the Swedish address from a Swedish page", async () => {
    await show("sv");
    await deliver({ type: "dm.created", message: dm("dm-1") });
    act(() => FakeNotification.instances[0].onclick!());
    expect(router.push).toHaveBeenCalledWith("/meddelanden/conv-9");
  });

  it("raises none for the person's own message arriving from another device", async () => {
    await show("en");
    await deliver({ type: "dm.created", message: dm("dm-2", { author: { id: me, name: "Me" } }) });
    expect(FakeNotification.instances).toEqual([]);
  });

  it("raises none for an edit, a delete or a read", async () => {
    await show("en");
    await deliver({ type: "dm.updated", message: dm("dm-1") });
    await act(async () => {
      FakeEventSource.latest.emit({ type: "dm.deleted", message: dm("dm-1") });
      FakeEventSource.latest.emit({ type: "dm.read", conversationId: "conv-9", lastReadAt: "2026-12-15T10:00:00.000Z" });
    });
    expect(FakeNotification.instances).toEqual([]);
  });

  it("still counts the message as unread for the header, which asks the server", async () => {
    await show("en");
    await deliver({ type: "dm.created", message: dm("dm-1") });
    expect(vi.mocked(fetch).mock.calls.some(([path]) => path === "/api/conversations/unread")).toBe(true);
  });
});

describe("a mention in a background tab", () => {
  it("raises a notification with who, where and what, in English", async () => {
    await show("en");
    await deliver({ type: "mention.created", mention: mention("msg-7") });

    const [shown] = FakeNotification.instances;
    expect(shown.title).toBe("Bob mentioned you in #critique (Design crew)");
    expect(shown.options).toEqual({ body: "@Alice look at this", tag: "mention:msg-7", lang: "en" });
  });

  it("speaks Swedish on the Swedish pages and opens the channel at its Swedish address", async () => {
    await show("sv");
    await deliver({ type: "mention.created", mention: mention("msg-7") });
    expect(FakeNotification.instances[0].title).toBe("Bob nämnde dig i #critique (Design crew)");
    act(() => FakeNotification.instances[0].onclick!());
    expect(router.push).toHaveBeenCalledWith("/servers/srv-1/chan-2");
  });

  it("opens the channel when it is clicked", async () => {
    await show("en");
    await deliver({ type: "mention.created", mention: mention("msg-7") });
    act(() => FakeNotification.instances[0].onclick!());
    expect(router.push).toHaveBeenCalledWith("/en/servers/srv-1/chan-2");
    expect(window.focus).toHaveBeenCalled();
  });

  it("raises none for a server the person turned off, and one for a server they did not", async () => {
    localStorage.setItem("muted-servers", JSON.stringify(["srv-1"]));
    await show("en");
    await deliver({ type: "mention.created", mention: mention("msg-7") });
    expect(FakeNotification.instances).toEqual([]);

    await act(async () => FakeEventSource.latest.emit({ type: "mention.created", mention: mention("msg-8", { serverId: "srv-2", serverName: "Book club" }) }));
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0].title).toBe("Bob mentioned you in #critique (Book club)");
  });

  it("does not let a muted server silence direct messages", async () => {
    localStorage.setItem("muted-servers", JSON.stringify(["srv-1"]));
    await show("en");
    await deliver({ type: "dm.created", message: dm("dm-1") });
    expect(FakeNotification.instances).toHaveLength(1);
  });
});

describe("when no notification is raised", () => {
  it("while the tab is in front: the message is on screen, with its unread marks", async () => {
    visibility = "visible";
    await show("en");
    await deliver({ type: "dm.created", message: dm("dm-1") });
    await act(async () => FakeEventSource.latest.emit({ type: "mention.created", mention: mention("msg-7") }));
    expect(FakeNotification.instances).toEqual([]);
  });

  it("without permission: never asked, or refused", async () => {
    for (const permission of ["default", "denied"] as const) {
      FakeNotification.permission = permission;
      await show("en");
      await deliver({ type: "dm.created", message: dm(`dm-${permission}`) });
      await act(async () => FakeEventSource.latest.emit({ type: "mention.created", mention: mention(`msg-${permission}`) }));
    }
    expect(FakeNotification.instances).toEqual([]);
  });

  it("in a browser with no notifications: nothing breaks", async () => {
    vi.stubGlobal("Notification", undefined);
    await show("en");
    await deliver({ type: "dm.created", message: dm("dm-1") });
    await act(async () => FakeEventSource.latest.emit({ type: "mention.created", mention: mention("msg-7") }));
    expect(FakeNotification.instances).toEqual([]);
  });

  it("in a browser that only allows them through a service worker: nothing breaks", async () => {
    vi.stubGlobal(
      "Notification",
      Object.assign(
        function Notification() {
          throw new TypeError("Illegal constructor");
        },
        { permission: "granted" },
      ),
    );
    await show("en");
    await expect(deliver({ type: "dm.created", message: dm("dm-1") })).resolves.toBeUndefined();
  });

  it("after the page is left: the stream is closed and nothing listens", async () => {
    await show("en");
    const stream = FakeEventSource.latest;
    stream.open();
    act(() => root.unmount());
    root = createRoot(container);
    expect(stream.readyState).toBe(FakeEventSource.CLOSED);
    stream.emit({ type: "dm.created", message: dm("dm-1") });
    expect(FakeNotification.instances).toEqual([]);
  });
});

describe("the notification settings", () => {
  const rows = () => [...container.querySelectorAll(".notification-servers li")];
  const switchOf = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button[role='switch']")].find((b) => b.getAttribute("aria-label")!.includes(name))!;
  const status = () => container.querySelector("[role='status']")?.textContent;
  const enableButton = () => [...container.querySelectorAll("button")].find((b) => b.getAttribute("role") !== "switch");

  it("lists the person's servers, each with a switch that is on, in English", async () => {
    await show("en", true);
    expect(container.querySelector("h2")!.textContent).toBe("Notifications");
    expect(rows().map((r) => r.textContent)).toEqual(["Design crew", "Book club"]);
    expect(switchOf("Design crew").getAttribute("aria-label")).toBe("Notify me of mentions in Design crew");
    expect(switchOf("Design crew").getAttribute("aria-checked")).toBe("true");
    expect(switchOf("Book club").getAttribute("aria-checked")).toBe("true");
  });

  it("is in Swedish on the Swedish page", async () => {
    await show("sv", true);
    expect(container.querySelector("h2")!.textContent).toBe("Aviseringar");
    expect(switchOf("Book club").getAttribute("aria-label")).toBe("Avisera mig om omnämnanden i Book club");
    expect(status()).toBe("Aviseringar är på i den här webbläsaren.");
  });

  it("turns one server off and on again, and keeps the choice in the browser", async () => {
    await show("en", true);
    act(() => switchOf("Design crew").click());
    expect(switchOf("Design crew").getAttribute("aria-checked")).toBe("false");
    expect(switchOf("Design crew").className).not.toContain("active");
    expect(switchOf("Book club").getAttribute("aria-checked")).toBe("true");
    expect(JSON.parse(localStorage.getItem("muted-servers")!)).toEqual(["srv-1"]);

    act(() => switchOf("Design crew").click());
    expect(switchOf("Design crew").getAttribute("aria-checked")).toBe("true");
    expect(JSON.parse(localStorage.getItem("muted-servers")!)).toEqual([]);
  });

  it("shows a server as off when the browser already holds that choice", async () => {
    localStorage.setItem("muted-servers", JSON.stringify(["srv-2"]));
    await show("en", true);
    expect(switchOf("Book club").getAttribute("aria-checked")).toBe("false");
    expect(switchOf("Design crew").getAttribute("aria-checked")).toBe("true");
  });

  it("follows a change made in another tab", async () => {
    await show("en", true);
    await act(async () => {
      localStorage.setItem("muted-servers", JSON.stringify(["srv-1"]));
      window.dispatchEvent(new StorageEvent("storage", { key: "muted-servers" }));
    });
    expect(switchOf("Design crew").getAttribute("aria-checked")).toBe("false");
  });

  it("turns a server off for the bridge at once: its next mention shows nothing", async () => {
    await show("en", true);
    act(() => switchOf("Design crew").click());
    await deliver({ type: "mention.created", mention: mention("msg-7") });
    expect(FakeNotification.instances).toEqual([]);

    act(() => switchOf("Design crew").click());
    await act(async () => FakeEventSource.latest.emit({ type: "mention.created", mention: mention("msg-8") }));
    expect(FakeNotification.instances).toHaveLength(1);
  });

  it("holds a server name of a hundred characters with no space in it", async () => {
    const long = "A".repeat(100);
    await act(async () =>
      root.render(
        fresh(
          <I18nProvider lang="en">
            <NotificationSettings servers={[{ id: "srv-9", name: long }]} />
          </I18nProvider>,
        ),
      ),
    );
    expect(rows()[0].textContent).toBe(long);
    expect(switchOf(long)).toBeDefined();
  });

  it("says so when the person is in no server", async () => {
    await act(async () => root.render(fresh(<I18nProvider lang="en"><NotificationSettings servers={[]} /></I18nProvider>)));
    expect(container.textContent).toContain("You are not in any server yet.");
    expect(container.querySelector(".notification-servers")).toBeNull();
  });

  describe("the permission", () => {
    it("asks only when the button is pressed, and says so after the person allows it", async () => {
      FakeNotification.permission = "default";
      await show("en", true);
      expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
      expect(status()).toBe("Notifications are off in this browser.");

      await act(async () => enableButton()!.click());
      expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
      expect(status()).toBe("Notifications are on in this browser.");
      expect(enableButton()).toBeUndefined();
    });

    it("says it is blocked when the person refuses, and offers no button to ask again", async () => {
      FakeNotification.permission = "default";
      FakeNotification.answer = "denied";
      await show("en", true);
      await act(async () => enableButton()!.click());
      expect(status()).toContain("blocks notifications from TheCord");
      expect(enableButton()).toBeUndefined();
    });

    it("says it is blocked when the browser already holds a refusal", async () => {
      FakeNotification.permission = "denied";
      await show("sv", true);
      expect(status()).toBe("Webbläsaren blockerar aviseringar från TheCord. Tillåt dem i webbplatsinställningarna för den här sidan och ladda sedan om.");
    });

    it("says the browser has none when it has none, and the switches still work", async () => {
      vi.stubGlobal("Notification", undefined);
      await show("en", true);
      expect(status()).toBe("This browser does not support notifications.");
      expect(enableButton()).toBeUndefined();
      act(() => switchOf("Book club").click());
      expect(switchOf("Book club").getAttribute("aria-checked")).toBe("false");
    });

    it("has a button in Swedish", async () => {
      FakeNotification.permission = "default";
      await show("sv", true);
      expect(enableButton()!.textContent).toBe("Slå på aviseringar");
    });
  });
});
