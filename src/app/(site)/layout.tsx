// The English root layout, for every page under /en.
import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import AppShell from "@/site/AppShell";
import { dictionary } from "@/i18n/dictionary";
import { SITE } from "@/site/routes";
import { shareCard } from "@/site/seo";
import { themeOf, viewportFor } from "@/site/theme";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: "TheCord",
  description: dictionary.en.meta.description,
  ...shareCard("en", { title: "TheCord", description: dictionary.en.meta.description }),
};

export async function generateViewport(): Promise<Viewport> {
  return viewportFor(themeOf((await headers()).get("cookie")));
}

export default function SiteLayoutEn({ children }: { children: React.ReactNode }) {
  return <AppShell lang="en">{children}</AppShell>;
}
