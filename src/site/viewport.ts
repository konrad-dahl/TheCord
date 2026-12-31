import type { Viewport } from "next";

/**
 * What both root layouts tell a phone's browser. `resizes-content` makes the on-screen keyboard shrink the page
 * instead of covering it, so the message box stays above the keyboard on Android; iOS Safari ignores it, and the
 * phone's panels follow the visual viewport instead (see useVisualViewport in Panels.tsx). `viewport-fit=cover` lets
 * the page use the whole screen, behind the status bar and the notch: the header, the chat's bar and the drawer start
 * below the top inset (`env(safe-area-inset-top)`), and the message box keeps clear of the home indicator. The
 * colour of the browser's bar is added per theme (viewportFor in theme.ts).
 */
export const siteViewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
};
