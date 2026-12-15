/** The emoji picker's size and the room it keeps from the window's edge and from its button. */
export const PICKER_WIDTH = 328;
export const PICKER_HEIGHT = 348;
export const PICKER_MARGIN = 8;
export const PICKER_GAP = 4;

export interface PickerPlace {
  left: number;
  width: number;
  maxHeight: number;
  /** Set when the picker opens below its button; the picker's top edge is this far from the top of the window. */
  top?: number;
  /** Set when it opens above; the picker's bottom edge is this far from the bottom of the window, so it hugs the button whatever its height. */
  bottom?: number;
  origin: "top right" | "bottom right";
}

interface Box {
  top: number;
  bottom: number;
  right: number;
}

interface Window {
  /** The layout window's size: what a fixed box is placed in. */
  width: number;
  height: number;
  /** The part the person sees, which is smaller while the on-screen keyboard is up. */
  visibleTop?: number;
  visibleBottom?: number;
}

/**
 * Where the picker goes, given its button's box and the window: against the button, right edges lined up, below it when
 * the room below is enough (or bigger than above) and above it otherwise, never outside the window, and shortened to the
 * room on its side. The edge that touches the button is the one that is set, so a picker that is shorter than its
 * maximum (a search with few answers) still sits against the button.
 */
export function placePicker(button: Box, win: Window): PickerPlace {
  const visibleTop = win.visibleTop ?? 0;
  const visibleBottom = win.visibleBottom ?? win.height;
  const width = Math.min(PICKER_WIDTH, Math.max(win.width - 2 * PICKER_MARGIN, 0));
  const left = Math.min(Math.max(button.right - width, PICKER_MARGIN), Math.max(win.width - width - PICKER_MARGIN, PICKER_MARGIN));
  const below = visibleBottom - button.bottom - PICKER_GAP - PICKER_MARGIN;
  const above = button.top - visibleTop - PICKER_GAP - PICKER_MARGIN;
  const useBelow = below >= PICKER_HEIGHT || below >= above;
  const room = useBelow ? below : above;
  const maxHeight = Math.max(Math.min(PICKER_HEIGHT, room), 0);
  return useBelow
    ? { left, width, maxHeight, top: button.bottom + PICKER_GAP, origin: "top right" }
    : { left, width, maxHeight, bottom: win.height - button.top + PICKER_GAP, origin: "bottom right" };
}

/** Whether two places are the same, so a scroll that moved nothing sets no state. */
export function samePlace(a: PickerPlace, b: PickerPlace): boolean {
  return a.left === b.left && a.width === b.width && a.maxHeight === b.maxHeight && a.top === b.top && a.bottom === b.bottom && a.origin === b.origin;
}
