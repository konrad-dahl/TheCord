// The English root layout, for every page under /en.
import type { Metadata } from "next";
import AppShell from "@/site/AppShell";
import { dictionary } from "@/i18n/dictionary";
import { SITE } from "@/site/routes";
import { shareCard } from "@/site/seo";
import { siteViewport } from "@/site/viewport";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: "TheCord",
  description: dictionary.en.meta.description,
  ...shareCard("en", { title: "TheCord", description: dictionary.en.meta.description }),
};

export const viewport = siteViewport;

export default function SiteLayoutEn({ children }: { children: React.ReactNode }) {
  return <AppShell lang="en">{children}</AppShell>;
}
