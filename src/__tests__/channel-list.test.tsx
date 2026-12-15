// The channel column: channels as "# name" with the open one marked, the Owner's controls, a delete that confirms on
// the button, the keyboard, and the address of every channel in both languages.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChannelList from "@/components/chat/ChannelList";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import type { RealtimeChannel } from "@/lib/realtime/bus";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

const channel = (id: string, name: string, position: number): RealtimeChannel => ({
  id,
  name,
  position,
  isPrivate: false,
  serverId: "s1",
  createdAt: "2026-12-14T09:00:00.000Z",
});
const channels = [channel("c1", "general", 0), channel("c2", "critique", 1), channel("c3", "assets", 2)];

describe("ChannelList", () => {
  let container: HTMLDivElement;
  let root: Root;
  let onChange: ReturnType<typeof vi.fn<(next: RealtimeChannel[]) => void>>;
  let fetchMock: ReturnType<typeof vi.fn>;

  async function mount(props: { isOwner: boolean; list?: RealtimeChannel[]; activeId?: string | null; lang?: Lang }) {
    await act(async () =>
      root.render(
        <I18nProvider lang={props.lang ?? "en"}>
          <DebugProvider>
            <ChannelList
              serverId="s1"
              channels={props.list ?? channels}
              activeId={props.activeId === undefined ? "c2" : props.activeId}
              isOwner={props.isOwner}
              onChange={onChange}
            />
          </DebugProvider>
        </I18nProvider>,
      ),
    );
  }

  const links = () => [...container.querySelectorAll<HTMLAnchorElement>("a[data-channel-link]")];
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const buttonByText = (text: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);
  const click = (el: Element | null | undefined) => act(async () => void (el as HTMLElement).click());
  const type = (el: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const submit = (selector: string) =>
    act(async () => void container.querySelector(selector)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  const keyDown = (el: Element, key: string, init: KeyboardEventInit = {}) =>
    act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })));

  beforeEach(() => {
    push.mockClear();
    onChange = vi.fn();
    fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true }) }));
    vi.stubGlobal("fetch", fetchMock);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("lists the channels as # name in their order and marks the open one", async () => {
    await mount({ isOwner: false });

    expect(links().map((a) => a.textContent)).toEqual(["#general", "#critique", "#assets"]);
    expect(links().map((a) => a.getAttribute("aria-current"))).toEqual([null, "page", null]);
    expect(container.querySelectorAll("li.is-active")).toHaveLength(1);
    expect(container.querySelector("li.is-active")!.textContent).toContain("critique");
  });

  it("links each channel to its own address in the language of the page", async () => {
    await mount({ isOwner: false, lang: "sv" });
    expect(links().map((a) => a.getAttribute("href"))).toEqual(["/servers/s1/c1", "/servers/s1/c2", "/servers/s1/c3"]);

    await mount({ isOwner: false, lang: "en" });
    expect(links().map((a) => a.getAttribute("href"))).toEqual(["/en/servers/s1/c1", "/en/servers/s1/c2", "/en/servers/s1/c3"]);
  });

  it("speaks Swedish on a Swedish page", async () => {
    await mount({ isOwner: true, lang: "sv" });
    expect(container.querySelector(".channel-nav")!.getAttribute("aria-label")).toBe("Kanaler");
    expect(button("Lägg till en kanal")).not.toBeNull();
  });

  it("gives the Owner a + and a menu on each channel", async () => {
    await mount({ isOwner: true });
    expect(button("Add a channel")).not.toBeNull();
    expect(container.querySelectorAll("button[data-channel-menu-trigger]")).toHaveLength(3);
  });

  it("gives a Moderator or a Guest no channel controls, only their own notification setting in the menu", async () => {
    await mount({ isOwner: false });
    expect(button("Add a channel")).toBeNull();
    expect(container.querySelectorAll("button[data-channel-menu-trigger]")).toHaveLength(3);
    await click(button("Options for #general"));
    expect([...container.querySelectorAll("[role=menuitem]")].map((b) => b.textContent)).toEqual(["Notifications: All messages"]);
  });

  it("opens a menu with rename, move up, move down and delete, and keeps the first channel from moving up", async () => {
    await mount({ isOwner: true });
    await click(button("Options for #general"));

    const items = [...container.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
    expect(items.map((b) => b.textContent)).toEqual(["Notifications: All messages", "Rename", "Set topic", "Move up", "Move down", "Who can read it", "Delete"]);
    expect(items.map((b) => b.disabled)).toEqual([false, false, false, true, false, false, false]);
  });

  it("cannot delete the only channel of a server", async () => {
    await mount({ isOwner: true, list: [channels[0]], activeId: "c1" });
    await click(button("Options for #general"));
    expect(buttonByText("Delete")!.disabled).toBe(true);
  });

  it("confirms a delete on the button: nothing is sent until the red button that names the channel is pressed", async () => {
    await mount({ isOwner: true });
    await click(button("Options for #critique"));
    await click(buttonByText("Delete"));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(buttonByText("Keep")).toBeDefined();
    expect(buttonByText("Delete #critique")).toBeDefined();

    await click(buttonByText("Keep")); // back to the menu, with nothing deleted
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(container.querySelector("[role=menu]")).not.toBeNull();

    await click(buttonByText("Delete"));
    await click(buttonByText("Delete #critique"));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/servers/s1/channels/c2");
    expect(fetchMock.mock.calls[0][1].method).toBe("DELETE");
    expect(onChange).toHaveBeenCalledWith([channels[0], channels[2]]);
  });

  it("moves a channel with a request for the place and a list in the new order", async () => {
    await mount({ isOwner: true });
    await click(button("Options for #assets"));
    await click(buttonByText("Move up"));

    expect(fetchMock.mock.calls[0][0]).toBe("/api/servers/s1/channels/c3");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ position: 1 });
    expect(onChange.mock.calls[0][0].map((c: RealtimeChannel) => c.name)).toEqual(["general", "assets", "critique"]);
  });

  it("renames a channel from the menu and sends the name the way it is stored", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ channel: channel("c2", "reviews", 1) }) });
    await mount({ isOwner: true });
    await click(button("Options for #critique"));
    await click(buttonByText("Rename"));

    const field = container.querySelector<HTMLInputElement>("input[data-channel-field]")!;
    expect(field.value).toBe("critique");
    await type(field, "Design Reviews");
    expect(field.value).toBe("design-reviews");
    await submit("form.channel-rename");

    expect(fetchMock.mock.calls[0][0]).toBe("/api/servers/s1/channels/c2");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ name: "design-reviews" });
    expect(onChange.mock.calls[0][0].map((c: RealtimeChannel) => c.name)).toEqual(["general", "reviews", "assets"]);
  });

  it("adds a channel: a space becomes a dash as it is typed, and the new channel opens", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ channel: channel("c4", "gear-talk", 3) }) });
    await mount({ isOwner: true });
    await click(button("Add a channel"));

    const field = container.querySelector<HTMLInputElement>("input#new-channel-name")!;
    await type(field, "gear talk");
    expect(field.value).toBe("gear-talk");
    await submit("form.channel-form");

    expect(fetchMock.mock.calls[0][0]).toBe("/api/servers/s1/channels");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ name: "gear-talk", kind: "TEXT" });
    expect(onChange.mock.calls[0][0].map((c: RealtimeChannel) => c.name)).toEqual(["general", "critique", "assets", "gear-talk"]);
    expect(push).toHaveBeenCalledWith("/en/servers/s1/c4");
  });

  it("shows the server's refusal in the language of the page and changes nothing", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: "A channel with that name already exists" }) });
    await mount({ isOwner: true, lang: "sv" });
    await click(button("Lägg till en kanal"));
    await type(container.querySelector<HTMLInputElement>("input#new-channel-name")!, "general");
    await submit("form.channel-form");

    expect(container.querySelector("[role=alert]")!.textContent).toBe("Det finns redan en kanal med det namnet");
    expect(onChange).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("is a keyboard list: the arrows, Home and End move the focus between channels, and Tab stops once, on the open one", async () => {
    await mount({ isOwner: false });
    const [first, second, third] = links();

    expect(links().map((a) => a.tabIndex)).toEqual([-1, 0, -1]);

    second.focus();
    await keyDown(second, "ArrowDown");
    expect(document.activeElement).toBe(third);
    await keyDown(third, "ArrowUp");
    expect(document.activeElement).toBe(second);
    await keyDown(second, "Home");
    expect(document.activeElement).toBe(first);
    await keyDown(first, "End");
    expect(document.activeElement).toBe(third);
    await keyDown(third, "ArrowDown");
    expect(document.activeElement).toBe(third); // the end of the list stays the end
  });

  it("leaves Alt + arrow to the workspace, which opens the channel above or below", async () => {
    await mount({ isOwner: false });
    const second = links()[1];
    second.focus();
    await keyDown(second, "ArrowDown", { altKey: true });
    expect(document.activeElement).toBe(second);
  });

  it("closes a menu with Escape and gives the focus back to the button that opened it", async () => {
    await mount({ isOwner: true });
    const trigger = button("Options for #assets")!;
    await click(trigger);
    expect(container.querySelector("[role=menu]")).not.toBeNull();

    await keyDown(container.querySelector("[role=menu]")!, "Escape");
    expect(container.querySelector("[role=menu]")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
