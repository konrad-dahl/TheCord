// The Swedish root layout, for every page at the root.
import type { Metadata } from "next";
import AppShell from "@/site/AppShell";
import { dictionary } from "@/i18n/dictionary";
import { SITE } from "@/site/routes";
import { shareCard } from "@/site/seo";
import { siteViewport } from "@/site/viewport";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: "TheCord",
  description: dictionary.sv.meta.description,
  ...shareCard("sv", { title: "TheCord", description: dictionary.sv.meta.description }),
};

export const viewport = siteViewport;

export default function SiteLayoutSv({ children }: { children: React.ReactNode }) {
  return <AppShell lang="sv">{children}</AppShell>;
}
