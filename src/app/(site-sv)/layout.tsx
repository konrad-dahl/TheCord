// The Swedish root layout, for every page at the root.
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
  description: dictionary.sv.meta.description,
  ...shareCard("sv", { title: "TheCord", description: dictionary.sv.meta.description }),
};

export async function generateViewport(): Promise<Viewport> {
  return viewportFor(themeOf((await headers()).get("cookie")));
}

export default function SiteLayoutSv({ children }: { children: React.ReactNode }) {
  return <AppShell lang="sv">{children}</AppShell>;
}
