// The workspace on a phone: the drawer (rail and channels), the chat and the members are panels of one row. A tap on a
// channel, a search hit or the search shortcut slides to the panel that has the thing, and the chat's bar has the
// buttons for the drawer and the members.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import { Panel, PanelTrack } from "@/components/chat/Panels";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import { PHONE_QUERY } from "@/lib/panels";
import type { RealtimeChannel } from "@/lib/realtime/bus";
import type { UnreadMap } from "@/lib/realtime/unread";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/chat/ChatContainer", () => ({ default: () => <div data-testid="chat" /> }));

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

const channel = (id: string, name: string, position: number): RealtimeChannel => ({
  id,
  name,
  position,
  serverId: "s1",
  createdAt: "2026-12-14T09:00:00.000Z",
});
const channels = [channel("c1", "general", 0), channel("c2", "critique", 1), channel("c3", "assets", 2)];
const me = { id: "member-me", role: "OWNER" as const, user: { id: "user-me", name: "Me" } };

describe("the workspace as panels", () => {
  let container: HTMLDivElement;
  let root: Root;
  const scrollTo = vi.fn();

  const render = (props: { channelId?: string | null; unread?: UnreadMap; otherMentions?: number; list?: RealtimeChannel[] } = {}) =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <PanelTrack className="row">
              <ServerWorkspace
                serverId="s1"
                header={<h1>Crew</h1>}
                rail={<nav data-testid="rail" />}
                initialChannels={props.list ?? channels}
                channelId={props.channelId === undefined ? "c1" : props.channelId}
                currentMember={me}
                isRestricted={false}
                initialMembers={[me.user]}
                initialUnread={props.unread ?? {}}
                otherMentions={props.otherMentions ?? 0}
              />
              <Panel name="members">
                <div data-testid="members" />
              </Panel>
            </PanelTrack>
          </DebugProvider>
        </I18nProvider>,
      ),
    );

  const track = () => container.querySelector<HTMLElement>(".row")!;
  const body = (name: string) => container.querySelector<HTMLElement>(`[data-panel=${name}] > .panel-body`)!;
  const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  const bar = (name: "menu" | "members") => container.querySelector<HTMLButtonElement>(`.chat-bar-${name}`)!;

  /** The row laid out as on a 390 px screen, scrolled to `left`. */
  const scrollRowTo = (left: number) =>
    act(async () => {
      Object.defineProperty(container.querySelector("[data-panel=chat]")!, "offsetLeft", { value: 334, configurable: true });
      Object.defineProperty(track(), "scrollWidth", { value: 1058, configurable: true });
      Object.defineProperty(track(), "clientWidth", { value: 390, configurable: true });
      Object.defineProperty(track(), "scrollLeft", { value: left, configurable: true, writable: true });
      track().dispatchEvent(new Event("scroll"));
    });

  beforeEach(() => {
    scrollTo.mockClear();
    router.push.mockClear();
    HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof HTMLElement.prototype.scrollTo;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === PHONE_QUERY,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ channels, messages: [], members: [] }) })));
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

  it("puts the rail and the channel column in the drawer, the chat in the middle and the members last", async () => {
    await render();
    expect([...track().children].map((el) => (el as HTMLElement).dataset.panel)).toEqual(["drawer", "chat", "members"]);
    const drawer = body("drawer");
    expect([...drawer.children].map((el) => el.getAttribute("data-testid") ?? el.className)).toEqual(["rail", "channel-column"]);
    expect(body("chat").querySelector(".chat-main-area")).not.toBeNull();
    expect(body("members").querySelector("[data-testid=members]")).not.toBeNull();
  });

  it("slides to the drawer and to the members from the buttons on the chat's bar", async () => {
    await render();
    await scrollRowTo(334);
    expect(bar("menu").getAttribute("aria-label")).toBe("Open the channels and your servers");
    expect(bar("members").getAttribute("aria-label")).toBe("Show the members");

    await click(bar("menu"));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "smooth" });
    await click(bar("members"));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 668, behavior: "smooth" });
  });

  it("slides back to the chat at once when a channel is tapped in the drawer", async () => {
    await render();
    await scrollRowTo(0);
    scrollTo.mockClear();

    const link = [...container.querySelectorAll<HTMLAnchorElement>("a[data-channel-link]")].find((a) => a.textContent === "#critique")!;
    // A click on a link in jsdom would navigate; the workspace only listens for it
    link.addEventListener("click", (event) => event.preventDefault());
    await click(link);
    expect(scrollTo).toHaveBeenCalledWith({ left: 334, behavior: "smooth" });
  });

  it("slides back to the chat when the channel on show changes under it, and not on the first render", async () => {
    await render({ channelId: "c1" });
    expect(scrollTo).not.toHaveBeenCalled();
    await scrollRowTo(0);
    await render({ channelId: "c2" });
    expect(scrollTo).toHaveBeenCalledWith({ left: 334, behavior: "smooth" });
  });

  // What is unread is read when the workspace is made, so each case is its own render
  it("shows a dot on the menu button when another channel has something unread", async () => {
    await render({ unread: { c1: { unread: false, mentions: 0 }, c2: { unread: true, mentions: 0 }, c3: { unread: false, mentions: 0 } } });
    expect(bar("menu").querySelector(".chat-bar-badge")).toBeNull();
    expect(bar("menu").querySelector(".chat-bar-dot")).not.toBeNull();
  });

  it("shows the mentions waiting in this server and the others on the menu button, instead of the dot", async () => {
    await render({ unread: { c2: { unread: true, mentions: 2 } }, otherMentions: 3 });
    expect(bar("menu").querySelector(".chat-bar-badge")!.textContent).toBe("5");
    expect(bar("menu").querySelector(".chat-bar-dot")).toBeNull();
  });

  it("shows nothing on the menu button for what is unread in the channel on show: it is on screen", async () => {
    await render({ unread: { c1: { unread: true, mentions: 0 } } });
    expect(bar("menu").querySelector(".chat-bar-badge")).toBeNull();
    expect(bar("menu").querySelector(".chat-bar-dot")).toBeNull();
  });

  it("keeps the bar and its buttons for a server with no channel, so the drawer can still be opened", async () => {
    await render({ channelId: null, list: [] });
    expect(container.querySelector(".chat-channel-bar.is-bare")).not.toBeNull();
    expect(container.querySelector(".chat-channel-title")).toBeNull();
    expect(bar("menu")).not.toBeNull();
  });

  it("brings the drawer in for Ctrl + K and puts the focus in the search box once it is in reach", async () => {
    await render();
    await scrollRowTo(334);
    const box = container.querySelector<HTMLInputElement>("input[type=search]")!;
    expect(body("drawer").hasAttribute("inert")).toBe(true);

    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true })));
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "smooth" });
    expect(document.activeElement).not.toBe(box);

    await scrollRowTo(0);
    expect(body("drawer").hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(box);
  });

  it("keeps the chat in reach while the search results fill the screen, so they can be tapped", async () => {
    await render();
    await scrollRowTo(0);
    expect(body("chat").hasAttribute("inert")).toBe(true);

    const box = container.querySelector<HTMLInputElement>("input[type=search]")!;
    await act(async () => box.focus());
    // Focusing the box shows no results yet: the chat stays out of reach until the query is long enough to search
    expect(container.querySelector(".search-panel")).toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "st");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector(".search-panel")).not.toBeNull();
    expect(body("chat").hasAttribute("inert")).toBe(false);
    expect(container.querySelector(".panel-scrim")!.classList.contains("is-shown")).toBe(false);
  });
});

// A wide screen: the same markup, no panel is out of reach
describe("the workspace on a wide screen", () => {
  it("leaves every panel in reach", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ channels, messages: [], members: [] }) })));
    vi.stubGlobal("EventSource", FakeEventSource);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const tree: ReactNode = (
      <I18nProvider lang="en">
        <DebugProvider>
          <PanelTrack>
            <ServerWorkspace
              serverId="s1"
              header={<h1>Crew</h1>}
              initialChannels={channels}
              channelId="c1"
              currentMember={me}
              isRestricted={false}
              initialMembers={[me.user]}
              initialUnread={{}}
              otherMentions={0}
            />
          </PanelTrack>
        </DebugProvider>
      </I18nProvider>
    );
    await act(async () => root.render(tree));
    expect(container.querySelectorAll("[inert]")).toHaveLength(0);
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
});
