import type { Viewport } from "next";

/**
 * What both root layouts tell a phone's browser. `resizes-content` makes the on-screen keyboard shrink the page
 * instead of covering it, so the message box stays above the keyboard on Android (iOS already does). The theme colour
 * is the page's own background, so the browser's bar reads as part of the app.
 */
export const siteViewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
  themeColor: "#1b1a19",
};
