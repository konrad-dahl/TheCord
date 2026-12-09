import type { Metadata } from "next";
import localFont from "next/font/local";
import "@/styles/theme.scss";
import Header from "@/components/Header";
import ConditionalFooter from "@/components/ConditionalFooter";
import { DebugProvider } from "@/contexts/DebugContext";
import { ClerkProvider } from "@clerk/nextjs";
import { isDemoAuth } from "@/lib/auth-mode";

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

export const metadata: Metadata = {
  title: "TheCord - Social Circles",
  description: "Connect with your circles",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const page = (
    <DebugProvider>
      <Header />
      <main className="layout-main">
        {children}
      </main>
      <ConditionalFooter />
    </DebugProvider>
  );

  return (
    // The font variables sit on <html>: the theme's --font-sans is declared on :root and reads them there.
    <html lang="en" className={`${schibsted.variable} ${jetbrainsMono.variable}`}>
      <body className="layout-body">
        {isDemoAuth ? page : <ClerkProvider>{page}</ClerkProvider>}
      </body>
    </html>
  );
}
