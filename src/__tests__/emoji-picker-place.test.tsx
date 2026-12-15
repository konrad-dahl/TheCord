// The reaction picker sits against the button that opened it, stays there while the list scrolls or the window changes,
// and its search field fits inside the box.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EmojiPicker from "@/components/chat/EmojiPicker";
import { I18nProvider } from "@/i18n/I18nProvider";
import { PICKER_GAP, PICKER_HEIGHT, PICKER_MARGIN, PICKER_WIDTH, placePicker } from "@/lib/picker-place";
import { bodyOf, pixels, rules } from "./compiled-css";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const button = (top: number, right: number) => ({ top, bottom: top + 44, right });

describe("placePicker", () => {
  const phone = { width: 390, height: 844 };

  it("opens below the button when there is room, right edges lined up", () => {
    const place = placePicker(button(200, 370), phone);
    expect(place.top).toBe(244 + PICKER_GAP);
    expect(place.bottom).toBeUndefined();
    expect(place.left + place.width).toBe(370);
    expect(place.maxHeight).toBe(PICKER_HEIGHT);
  });

  it("opens above it when the room below is short, and anchors by its bottom edge so it hugs the button at any height", () => {
    const place = placePicker(button(700, 370), phone);
    expect(place.top).toBeUndefined();
    expect(place.bottom).toBe(844 - 700 + PICKER_GAP);
    expect(place.origin).toBe("bottom right");
  });

  it("shortens the picker to the room when neither side has enough, and takes the larger side", () => {
    const small = { width: 390, height: 500 };
    const place = placePicker(button(300, 370), small);
    // 500 - 344 - 4 - 8 = 144 below, 300 - 4 - 8 = 288 above
    expect(place.bottom).toBeDefined();
    expect(place.maxHeight).toBe(288);
  });

  it("never leaves the window sideways and narrows to a narrow window", () => {
    expect(placePicker(button(100, 30), phone).left).toBe(PICKER_MARGIN);
    const narrow = placePicker(button(100, 330), { width: 320, height: 700 });
    expect(narrow.width).toBe(320 - 2 * PICKER_MARGIN);
    expect(narrow.left + narrow.width).toBeLessThanOrEqual(320 - PICKER_MARGIN);
    expect(placePicker(button(100, 2000), { width: 1440, height: 900 }).left + PICKER_WIDTH).toBeLessThanOrEqual(1440 - PICKER_MARGIN);
  });

  it("keeps out of the part of the window the keyboard covers", () => {
    const place = placePicker(button(300, 370), { width: 390, height: 844, visibleTop: 0, visibleBottom: 500 });
    expect(place.bottom).toBeDefined();
  });
});

describe("the picker in the page", () => {
  let container: HTMLDivElement;
  let root: Root;
  let anchor: HTMLButtonElement;
  let rect: { top: number; bottom: number; right: number };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    anchor = document.createElement("button");
    document.body.appendChild(anchor);
    rect = { top: 700, bottom: 744, right: 370 };
    anchor.getBoundingClientRect = () => ({ ...rect, left: rect.right - 44, width: 44, height: 44, x: rect.right - 44, y: rect.top, toJSON() {} }) as DOMRect;
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("innerHeight", 844);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    anchor.remove();
    vi.unstubAllGlobals();
  });

  const open = (onClose = vi.fn()) =>
    act(async () =>
      root.render(
        <I18nProvider lang="en">
          <EmojiPicker anchor={anchor} onPick={() => {}} onClose={onClose} />
        </I18nProvider>,
      ),
    );
  const picker = () => container.querySelector<HTMLElement>(".emoji-picker")!;

  it("sits against the button and follows it when the list scrolls", async () => {
    await open();
    expect(picker().style.bottom).toBe("148px");
    rect = { top: 400, bottom: 444, right: 370 };
    // a scroll event does not bubble, so the picker listens for it in the capture phase on the window
    await act(async () => void anchor.dispatchEvent(new Event("scroll")));
    expect(picker().style.top).toBe("448px");
    expect(picker().style.bottom).toBe("");
  });

  it("closes when its button has left the page", async () => {
    const onClose = vi.fn();
    await open(onClose);
    anchor.remove();
    await act(async () => void window.dispatchEvent(new Event("resize")));
    expect(onClose).toHaveBeenCalledWith(false);
  });

  it("has a search field that is not wider than the box it sits in", () => {
    // The selector carries the input type: the global input[type="search"] rule (width 100%) is more specific than a class.
    // Sass prints the attribute value without its quotes, and bodyOf matches the compiled selector exactly.
    const search = bodyOf("input[type=search].emoji-picker-search");
    expect(search).toMatch(/width:\s*auto/);
    expect(search).toMatch(/align-self:\s*stretch/);
  });

  it("makes the field a 44 px target at 16 px on a phone and leaves it as it is on a desktop", () => {
    // iOS zooms the page when a focused field is under 16 px. The phone rule is on this selector only, and the width, margin
    // and stretch that keep the field inside the box are not touched by it.
    const phoneRule = rules.filter((r) => r.media === "(max-width: 768px)" && r.selector === "input[type=search].emoji-picker-search");
    expect(phoneRule).toHaveLength(1);
    expect(phoneRule[0].body).toMatch(/min-height:\s*44px/);
    expect(phoneRule[0].body).toMatch(/font-size:\s*16px/);
    expect(phoneRule[0].body).not.toMatch(/width|margin|padding|align-self/);
    expect(pixels("input[type=search].emoji-picker-search", "min-height")).toBe(44);
    expect(pixels("input[type=search].emoji-picker-search", "font-size")).toBe(16);
    const desktop = bodyOf("input[type=search].emoji-picker-search", 1440);
    expect(desktop).toMatch(/font-size:\s*var\(--font-size-sm\)/);
    expect(desktop).toMatch(/padding:\s*var\(--space-sm\) var\(--space-md\)/);
    expect(desktop).not.toMatch(/min-height/);
  });
});
