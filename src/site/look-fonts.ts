import localFont from "next/font/local";
import type { Look } from "@/site/look";

// The faces of the three looks. They are not preloaded and their classes sit on <html> only for the look that is on, so
// a request with no `look` cookie asks for none of these files and the page loads exactly what it did before.
const ledgerSerif = localFont({
  src: [
    { path: "../fonts/SourceSerif4.woff2", style: "normal", weight: "200 900" },
    { path: "../fonts/SourceSerif4-Italic.woff2", style: "italic", weight: "200 900" },
  ],
  variable: "--font-look-a-serif",
  display: "swap",
  preload: false,
  adjustFontFallback: "Times New Roman",
});

const ledgerSans = localFont({
  src: "../fonts/SourceSans3.woff2",
  variable: "--font-look-a-sans",
  weight: "200 900",
  display: "swap",
  preload: false,
});

const consoleSans = localFont({
  src: "../fonts/Inter.woff2",
  variable: "--font-look-b-sans",
  weight: "100 900",
  display: "swap",
  preload: false,
});

const commonsSans = localFont({
  src: "../fonts/Figtree.woff2",
  variable: "--font-look-c-sans",
  weight: "300 900",
  display: "swap",
  preload: false,
});

const LOOK_FONT_CLASSES: Record<Look, string> = {
  a: `${ledgerSerif.variable} ${ledgerSans.variable}`,
  b: consoleSans.variable,
  c: commonsSans.variable,
};

/** The font variables a look needs, for <html>. */
export const lookFontClasses = (look: Look): string => LOOK_FONT_CLASSES[look];
