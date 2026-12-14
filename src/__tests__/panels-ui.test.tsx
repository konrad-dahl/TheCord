// The row of panels on a phone: which panel is out of reach, how a tap or Escape slides to another one, and that a
// wide screen is left alone.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Panel, PanelTrack, usePanels } from "@/components/chat/Panels";
import { I18nProvider } from "@/i18n/I18nProvider";
import { PHONE_QUERY } from "@/lib/panels";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What the page's buttons do: slide to a panel. */
function Buttons() {
  const { show, view } = usePanels();
  return (
    <>
      <button data-testid="to-drawer" onClick={() => show("drawer")} />
      <button data-testid="to-members" onClick={() => show("members")} />
      <output data-testid="view">{view}</output>
    </>
  );
}

describe("the row of panels", () => {
  let container: HTMLDivElement;
  let root: Root;
  const scrollTo = vi.fn();

  const screen = ({ phone, reduceMotion = false }: { phone: boolean; reduceMotion?: boolean }) =>
    vi.stubGlobal(
      "matchMedia",
      (query: string) => ({
        matches: query === PHONE_QUERY ? phone : query.includes("prefers-reduced-motion") ? reduceMotion : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    );

  const render = (extra: ReactNode = null) =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <PanelTrack className="row">
            <Panel name="drawer">
              <a href="#channel">channel</a>
            </Panel>
            <Panel name="chat">
              <textarea />
            </Panel>
            <Panel name="members">
              <span>members</span>
            </Panel>
            <Buttons />
            {extra}
          </PanelTrack>
        </I18nProvider>,
      ),
    );

  const track = () => container.querySelector<HTMLElement>(".row")!;
  const body = (name: string) => container.querySelector<HTMLElement>(`[data-panel=${name}] > .panel-body`)!;
  const scrim = () => container.querySelector<HTMLElement>(".panel-scrim")!;
  const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));

  /** The row laid out as on a 390 px screen: the chat's left edge at 334, 668 to scroll in all. Scrolled to `left`. */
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
    HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof HTMLElement.prototype.scrollTo;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("on a phone shows the chat first, and keeps the drawer and the members out of the keyboard's and the screen reader's reach", async () => {
    screen({ phone: true });
    await render();
    expect(track().hasAttribute("data-ready")).toBe(true);
    expect(track().dataset.view).toBe("chat");
    expect(body("chat").hasAttribute("inert")).toBe(false);
    expect(body("drawer").hasAttribute("inert")).toBe(true);
    expect(body("members").hasAttribute("inert")).toBe(true);
    expect(scrim().getAttribute("aria-hidden")).toBe("true");
    expect(scrim().classList.contains("is-shown")).toBe(false);
  });

  it("follows a swipe: the panel the row rests on is the one in reach, and the chat's strip becomes the way back", async () => {
    screen({ phone: true });
    await render();

    await scrollRowTo(0);
    expect(container.querySelector("[data-testid=view]")!.textContent).toBe("drawer");
    expect(body("drawer").hasAttribute("inert")).toBe(false);
    expect(body("chat").hasAttribute("inert")).toBe(true);
    expect(scrim().classList.contains("is-shown")).toBe(true);
    expect(scrim().getAttribute("aria-hidden")).toBe("false");

    await scrollRowTo(668);
    expect(container.querySelector("[data-testid=view]")!.textContent).toBe("members");
    expect(body("members").hasAttribute("inert")).toBe(false);
    expect(body("drawer").hasAttribute("inert")).toBe(true);

    await scrollRowTo(334);
    expect(container.querySelector("[data-testid=view]")!.textContent).toBe("chat");
    expect(body("chat").hasAttribute("inert")).toBe(false);
  });

  it("slides to a panel when a button asks, and back to the chat from the strip of chat beside it", async () => {
    screen({ phone: true });
    await render();
    await scrollRowTo(334);
    scrollTo.mockClear();

    await click(container.querySelector("[data-testid=to-drawer]")!);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "smooth" });
    await click(container.querySelector("[data-testid=to-members]")!);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 668, behavior: "smooth" });

    await scrollRowTo(668);
    await click(scrim());
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 334, behavior: "smooth" });
  });

  it("jumps instead of gliding for a person who asked for less motion", async () => {
    screen({ phone: true, reduceMotion: true });
    await render();
    await scrollRowTo(334);
    await click(container.querySelector("[data-testid=to-drawer]")!);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "auto" });
  });

  it("moves the focus into the panel that comes into reach, and back to the chat's when that returns", async () => {
    screen({ phone: true });
    await render();
    const textarea = container.querySelector("textarea")!;
    await act(async () => textarea.focus());

    await scrollRowTo(0);
    expect(document.activeElement).toBe(body("drawer"));
    await scrollRowTo(668);
    expect(document.activeElement).toBe(body("members"));
    await scrollRowTo(334);
    expect(document.activeElement).toBe(body("chat"));
  });

  it("does not take the focus on the first render", async () => {
    screen({ phone: true });
    await render();
    expect(document.activeElement).toBe(document.body);
  });

  it("goes back to the chat on Escape, whatever has the focus, unless something already used the key", async () => {
    screen({ phone: true });
    await render();
    await scrollRowTo(0);
    scrollTo.mockClear();

    const link = container.querySelector("a")!;
    const escape = () => new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });

    const claimed = escape();
    link.addEventListener("keydown", (e) => e.preventDefault(), { once: true });
    await act(async () => void link.dispatchEvent(claimed));
    expect(scrollTo).not.toHaveBeenCalled();

    await act(async () => void link.dispatchEvent(escape()));
    expect(scrollTo).toHaveBeenCalledWith({ left: 334, behavior: "smooth" });

    // The focus is on the page itself once the panel it was in has slid away
    scrollTo.mockClear();
    await act(async () => void document.body.dispatchEvent(escape()));
    expect(scrollTo).toHaveBeenCalledWith({ left: 334, behavior: "smooth" });
  });

  it("does not listen for Escape while the chat is on show", async () => {
    screen({ phone: true });
    await render();
    await scrollRowTo(334);
    scrollTo.mockClear();
    await act(async () => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("is left alone on a wide screen: nothing is inert and the buttons do nothing", async () => {
    screen({ phone: false });
    await render();
    for (const name of ["drawer", "chat", "members"]) expect(body(name).hasAttribute("inert")).toBe(false);
    expect(container.querySelector("[data-testid=view]")!.textContent).toBe("chat");
    await click(container.querySelector("[data-testid=to-drawer]")!);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe("panels outside a row", () => {
  it("answer with the chat and do nothing, so a page that has no row still renders them", () => {
    const seen: string[] = [];
    function Probe() {
      const { view, phone, show } = usePanels();
      show("drawer");
      seen.push(`${view}:${phone}`);
      return null;
    }
    const el = document.createElement("div");
    const root = createRoot(el);
    act(() => root.render(<Probe />));
    expect(seen).toEqual(["chat:false"]);
    act(() => root.unmount());
  });
});
