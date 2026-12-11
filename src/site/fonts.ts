import localFont from "next/font/local";

// Both typefaces ship in the repo (src/fonts), so a build or a preview calls no font host.
const schibsted = localFont({
  src: "../fonts/SchibstedGrotesk.woff2",
  variable: "--font-schibsted",
  weight: "400 900",
  display: "swap",
});

const jetbrainsMono = localFont({
  src: "../fonts/JetBrainsMono.woff2",
  variable: "--font-jetbrains-mono",
  weight: "100 800",
  display: "swap",
});

/** The font variables sit on <html>: the theme's --font-sans is declared on :root and reads them there. */
export const fontClasses = `${schibsted.variable} ${jetbrainsMono.variable}`;
