// The messages pages on a phone: the list of conversations is the drawer (with the servers' rail), the conversation is
// the chat, and the chat's bar has the menu button. A tap on the rail opens the page it leads to on its drawer, the
// list's own address starts on the drawer, and the page follows the visual viewport while the keyboard is up.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DirectProvider from "@/components/direct/DirectProvider";
import EncryptedDirectWorkspace from "@/components/direct/EncryptedDirectWorkspace";
import ServerRail from "@/components/chat/ServerRail";
import { Panel, PanelTrack } from "@/components/chat/Panels";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { ConversationSummary } from "@/lib/direct";
import { PHONE_QUERY, requestDrawerOnArrival, takeDrawerOnArrival } from "@/lib/panels";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/meddelanden" }));
vi.mock("@/components/chat/ChatContainer", () => ({ default: () => <div data-testid="chat" /> }));
// The device is open and ready; what it draws about itself under the list has tests of its own
const held = vi.hoisted(() => ({ unread: {} as Record<string, number> }));
vi.mock("@/components/e2ee/E2eeProvider", async () => {
  const device = (await import("./fake-direct-device")).readyDevice([], () => held.unread);
  return { useE2ee: () => device };
});
vi.mock("@/components/e2ee/ApproveDevice", () => ({ default: () => null }));
vi.mock("@/components/e2ee/DeviceList", () => ({ default: () => null }));
vi.mock("@/components/e2ee/DeviceHistory", () => ({ default: () => null }));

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
// What the server lists: who the conversation is with, and nothing of what is in it
const summary = (id: string, name: string): ConversationSummary => ({ id, other: { id: `u-${name.toLowerCase()}`, name }, last: null, unread: 0 });
const conversations = [summary("c1", "Bob"), summary("c2", "Carla")];
const servers = [
  { id: "s1", name: "Design Review", unread: false, mentions: 0 },
  { id: "s2", name: "Weekend hikers", unread: true, mentions: 1 },
];

describe("the messages pages as panels", () => {
  let container: HTMLDivElement;
  let root: Root;
  const scrollTo = vi.fn();

  const render = ({ lang = "en", active = true }: { lang?: Lang; active?: boolean } = {}) =>
    act(async () =>
      root.render(
        <I18nProvider lang={lang}>
          <DebugProvider>
            <DirectProvider>
              <PanelTrack className="row" initial={active ? "chat" : "drawer"}>
                <EncryptedDirectWorkspace
                  viewer={me}
                  initialConversations={conversations}
                  initialNow="2026-12-15T10:05:00.000Z"
                  active={active ? { id: "c1", other: { id: "u-bob", name: "Bob" }, canSend: true } : null}
                  rail={<ServerRail servers={servers} activeId={null} messagesActive />}
                />
              </PanelTrack>
            </DirectProvider>
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  const track = () => container.querySelector<HTMLElement>(".row")!;
  const body = (name: string) => container.querySelector<HTMLElement>(`[data-panel=${name}] > .panel-body`)!;
  const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));
  const menu = () => container.querySelector<HTMLButtonElement>(".chat-bar-menu")!;

  /** The row laid out as on a 390 px screen (a drawer 334 px wide, no member list), scrolled to `left`. */
  const scrollRowTo = (left: number) =>
    act(async () => {
      Object.defineProperty(container.querySelector("[data-panel=chat]")!, "offsetLeft", { value: 334, configurable: true });
      Object.defineProperty(track(), "scrollWidth", { value: 724, configurable: true });
      Object.defineProperty(track(), "clientWidth", { value: 390, configurable: true });
      Object.defineProperty(track(), "scrollLeft", { value: left, configurable: true, writable: true });
      track().dispatchEvent(new Event("scroll"));
    });

  beforeEach(() => {
    scrollTo.mockClear();
    takeDrawerOnArrival();
    HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof HTMLElement.prototype.scrollTo;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === PHONE_QUERY,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ conversations }) })));
    held.unread = { c2: 2 };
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

  it("has the rail and the list of conversations in the drawer, the conversation in the chat and no member list", async () => {
    await render();
    expect([...track().children].map((el) => (el as HTMLElement).dataset.panel)).toEqual(["drawer", "chat"]);
    expect([...body("drawer").children].map((el) => el.className)).toEqual(["server-rail", "channel-column direct-column"]);
    expect(body("drawer").querySelectorAll("a.direct-row")).toHaveLength(2);
    expect(body("chat").querySelector("[data-testid=chat]")).not.toBeNull();
    expect(container.querySelector(".header")).toBeNull();
  });

  it("starts on the conversation, and on the list when the address is the list's own", async () => {
    await render();
    expect(track().dataset.view).toBe("chat");
    expect(body("drawer").hasAttribute("inert")).toBe(true);

    await act(async () => root.unmount());
    root = createRoot(container);
    await render({ active: false });
    expect(track().dataset.view).toBe("drawer");
    expect(body("drawer").hasAttribute("inert")).toBe(false);
    expect(body("chat").hasAttribute("inert")).toBe(true);
    expect(container.querySelector(".chat-state .state-title")!.textContent).toBe("Choose a conversation");
  });

  it("slides to the list from the menu button on the chat's bar, in each language", async () => {
    await render();
    await scrollRowTo(334);
    expect(menu().getAttribute("aria-label")).toBe("Open your conversations and servers");
    await click(menu());
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "smooth" });

    await render({ lang: "sv" });
    expect(menu().getAttribute("aria-label")).toBe("Öppna dina konversationer och servrar");
  });

  it("marks the menu button when another conversation has something unread, and not for the one that is open", async () => {
    await render();
    expect(menu().querySelector(".chat-bar-dot")).not.toBeNull();
    await act(async () => root.unmount());
    root = createRoot(container);
    held.unread = { c1: 3 };
    await render();
    expect(menu().querySelector(".chat-bar-dot")).toBeNull();
  });

  it("slides the chat in at a tap on a conversation, and the way back is a swipe or the strip of chat", async () => {
    await render({ active: false });
    await scrollRowTo(0);
    scrollTo.mockClear();
    await click(body("drawer").querySelector("a.direct-row")!);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 334, behavior: "smooth" });
  });

  it("marks the messages on the rail, and no server", async () => {
    await render();
    const messages = container.querySelector(".rail-messages")!;
    expect(messages.classList.contains("is-active")).toBe(true);
    expect(messages.getAttribute("aria-current")).toBe("page");
    expect(container.querySelector(".rail-item.is-active")).toBeNull();
  });
});

describe("a tap on the rail", () => {
  let container: HTMLDivElement;
  let root: Root;
  const scrollTo = vi.fn();

  const render = (props: { activeId: string | null; messagesActive?: boolean }) =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DirectProvider>
            <PanelTrack className="row">
              <Panel name="drawer">
                <ServerRail servers={servers} activeId={props.activeId} messagesActive={props.messagesActive} />
              </Panel>
              <Panel name="chat">
                <span />
              </Panel>
            </PanelTrack>
          </DirectProvider>
        </I18nProvider>,
      ),
    );
  const tap = async (el: Element, init: MouseEventInit = {}) => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
    // What the page did with the tap, read after the page's handlers; the browser's own navigation is then stopped
    let prevented = false;
    const settle = (e: Event) => {
      prevented = e.defaultPrevented;
      e.preventDefault();
    };
    document.addEventListener("click", settle, { once: true });
    await act(async () => void el.dispatchEvent(event));
    return { defaultPrevented: prevented };
  };
  const tile = (id: string) => container.querySelector<HTMLAnchorElement>(`a[href$="/servers/${id}"]`)!;

  beforeEach(() => {
    scrollTo.mockClear();
    takeDrawerOnArrival();
    HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof HTMLElement.prototype.scrollTo;
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === PHONE_QUERY, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal("EventSource", FakeEventSource);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    takeDrawerOnArrival();
  });

  it("on another server lets the navigation go and asks for that page to open on its drawer", async () => {
    await render({ activeId: "s1" });
    const event = await tap(tile("s2"));
    expect(event.defaultPrevented).toBe(false);
    expect(takeDrawerOnArrival()).toBe(true);
  });

  it("on the messages, from a server, asks for the drawer the same way", async () => {
    await render({ activeId: "s1" });
    const event = await tap(container.querySelector(".rail-messages")!);
    expect(event.defaultPrevented).toBe(false);
    expect(takeDrawerOnArrival()).toBe(true);
  });

  it("on the server that is open stays on the page and shows its drawer", async () => {
    await render({ activeId: "s1" });
    const event = await tap(tile("s1"));
    expect(event.defaultPrevented).toBe(true);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "smooth" });
    expect(takeDrawerOnArrival()).toBe(false);
  });

  it("on the messages when they are open stays on the page", async () => {
    await render({ activeId: null, messagesActive: true });
    const event = await tap(container.querySelector(".rail-messages")!);
    expect(event.defaultPrevented).toBe(true);
    expect(takeDrawerOnArrival()).toBe(false);
  });

  it("with a modifier key opens a new tab, which starts as any page does", async () => {
    await render({ activeId: "s1" });
    await tap(tile("s2"), { ctrlKey: true });
    expect(takeDrawerOnArrival()).toBe(false);
  });

  it("opens the page it leads to on the drawer: a page that mounts after the request starts there", async () => {
    requestDrawerOnArrival();
    await render({ activeId: "s2" });
    const track = container.querySelector<HTMLElement>(".row")!;
    expect(track.dataset.view).toBe("drawer");
    // Taken by that page: the next one starts as usual
    expect(takeDrawerOnArrival()).toBe(false);
  });
});

describe("the page and the keyboard", () => {
  let container: HTMLDivElement;
  let root: Root;
  const listeners = new Map<string, () => void>();
  const visual = { height: 844, offsetTop: 0, addEventListener: (type: string, fn: () => void) => listeners.set(type, fn), removeEventListener: (type: string) => listeners.delete(type) };

  const mount = () =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <PanelTrack className="row">
            <Panel name="chat">
              <span />
            </Panel>
          </PanelTrack>
        </I18nProvider>,
      ),
    );
  const fire = (type: string) => act(async () => void listeners.get(type)?.());
  const rootStyle = (name: string) => document.documentElement.style.getPropertyValue(name);

  beforeEach(() => {
    listeners.clear();
    visual.height = 844;
    visual.offsetTop = 0;
    vi.stubGlobal("visualViewport", visual);
    vi.stubGlobal("innerHeight", 844);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("on a phone gives the root the visible box, and follows it as the keyboard comes and goes", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === PHONE_QUERY, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    await mount();
    expect(rootStyle("--vv-height")).toBe("844px");
    expect(rootStyle("--vv-top")).toBe("0px");
    expect("keyboard" in document.documentElement.dataset).toBe(false);

    // iOS: the keyboard covers the bottom, and the page is scrolled up to the field
    visual.height = 510;
    visual.offsetTop = 80;
    await fire("resize");
    expect(rootStyle("--vv-height")).toBe("510px");
    expect(rootStyle("--vv-top")).toBe("80px");
    expect("keyboard" in document.documentElement.dataset).toBe(true);

    visual.offsetTop = 120;
    await fire("scroll");
    expect(rootStyle("--vv-top")).toBe("120px");

    visual.height = 844;
    visual.offsetTop = 0;
    await fire("resize");
    expect(rootStyle("--vv-height")).toBe("844px");
    expect("keyboard" in document.documentElement.dataset).toBe(false);
  });

  it("leaves the root alone when the page unmounts, and on a wide screen", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === PHONE_QUERY, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    await mount();
    await act(async () => root.unmount());
    expect(rootStyle("--vv-height")).toBe("");
    expect(listeners.size).toBe(0);

    root = createRoot(container);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    await mount();
    expect(rootStyle("--vv-height")).toBe("");
    expect(listeners.size).toBe(0);
  });
});
