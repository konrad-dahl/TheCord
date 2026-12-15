import type { Viewport } from "next";
import { LOOK_THEME_COLOR, type Look } from "@/site/look";

/**
 * What both root layouts tell a phone's browser. `resizes-content` makes the on-screen keyboard shrink the page
 * instead of covering it, so the message box stays above the keyboard on Android; iOS Safari ignores it, and the
 * phone's panels follow the visual viewport instead (see useVisualViewport in Panels.tsx). `viewport-fit=cover` lets
 * the page use the whole screen, behind the status bar and the notch: the header, the chat's bar and the drawer start
 * below the top inset (`env(safe-area-inset-top)`), and the message box keeps clear of the home indicator. The theme
 * colour is the page's own background, so the browser's bar reads as part of the app.
 */
export const siteViewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#1b1a19",
};

/** The viewport for a request: the default's, with the browser bar in the colour of the look that is on. */
export const viewportFor = (look: Look | null): Viewport => (look ? { ...siteViewport, themeColor: LOOK_THEME_COLOR[look] } : siteViewport);
