/**
 * The phone layout of a server's chat: three panels in a row that the person swipes between. The channel drawer (with
 * the server rail beside it) is on the left, the chat in the middle and the member list on the right. The row is a
 * native scroll container with scroll snapping, so the browser does the finger tracking and the fling; this file only
 * decides which panel the row is showing.
 */

export type PanelName = "drawer" | "chat" | "members";

/** The scroll position at which each panel is in place. */
export type PanelOffsets = Record<PanelName, number>;

/** The screen widths that get the panels. The same width is written as a media query in theme.scss. */
export const PHONE_QUERY = "(max-width: 768px)";

/** The panel whose place is nearest to where the row is scrolled; the chat wins a tie, so it is the panel to rest on. */
export function nearestPanel(scrollLeft: number, offsets: PanelOffsets): PanelName {
  let best: PanelName = "chat";
  let bestDistance = Math.abs(scrollLeft - offsets.chat);
  for (const name of ["drawer", "members"] as const) {
    const distance = Math.abs(scrollLeft - offsets[name]);
    if (distance < bestDistance) {
      best = name;
      bestDistance = distance;
    }
  }
  return best;
}

/** How long a tap on the rail stays valid while the page it leads to loads. A tap that never arrived must not open a drawer minutes later. */
const ARRIVAL_WINDOW_MS = 10_000;

let drawerRequestedAt: number | null = null;

/**
 * A tap on a server (or on the messages) in the rail opens that page on its drawer, not on its chat. The page is a new
 * one, so the request is carried in the module, which outlives a client-side navigation, and the page's row of panels
 * takes it when it mounts.
 */
export function requestDrawerOnArrival(now: number = Date.now()): void {
  drawerRequestedAt = now;
}

/** Whether the page that just mounted was asked for by a tap on the rail. Asking again answers no: one request opens one page. */
export function takeDrawerOnArrival(now: number = Date.now()): boolean {
  const requestedAt = drawerRequestedAt;
  drawerRequestedAt = null;
  return requestedAt !== null && now - requestedAt <= ARRIVAL_WINDOW_MS;
}
