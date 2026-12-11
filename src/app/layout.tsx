import type { Metadata } from "next";
import localFont from "next/font/local";
import "@konrad-dahl/clerk-kit/account.css";
import "@/styles/theme.scss";
import Header from "@/components/Header";
import ConditionalFooter from "@/components/ConditionalFooter";
import { DebugProvider } from "@/contexts/DebugContext";
import { ClerkProvider } from "@clerk/nextjs";
import { accountAppearance } from "@konrad-dahl/clerk-kit/account";
import { isDemoAuth } from "@/lib/auth-mode";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary } from "@/i18n/dictionary";
import { getLang } from "@/i18n/server";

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

export async function generateMetadata(): Promise<Metadata> {
  const lang = await getLang();
  return { title: "TheCord", description: dictionary[lang].meta.description };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const lang = await getLang();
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
    <html lang={lang} className={`${schibsted.variable} ${jetbrainsMono.variable}`}>
      <body className="layout-body">
        <I18nProvider lang={lang}>{isDemoAuth ? page : <ClerkProvider appearance={accountAppearance()}>{page}</ClerkProvider>}</I18nProvider>
      </body>
    </html>
  );
}
