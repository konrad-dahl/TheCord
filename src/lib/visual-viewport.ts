/**
 * Where the visible part of the page is when the on-screen keyboard is up. iOS Safari does not shrink the page for the
 * keyboard (Android does, see `interactiveWidget` in src/site/viewport.ts): it keeps the layout viewport and shows the
 * visual viewport, a smaller box that may also be scrolled down inside it. The phone's panels are sized to that box, so
 * the message box sits right over the keyboard.
 */

export interface ViewportBox {
  /** The visible height in px. */
  height: number;
  /** How far down the layout viewport the visible part starts, in px. */
  top: number;
  /** The keyboard is up: the visible part is clearly shorter than the layout viewport. */
  keyboard: boolean;
}

/** The least height lost for it to be a keyboard and not the browser's own bar growing and shrinking. */
const KEYBOARD_MIN_HEIGHT = 150;

export function viewportBox(visual: { height: number; offsetTop: number }, layoutHeight: number): ViewportBox {
  return {
    height: Math.round(visual.height),
    top: Math.max(Math.round(visual.offsetTop), 0),
    keyboard: layoutHeight - visual.height > KEYBOARD_MIN_HEIGHT,
  };
}
