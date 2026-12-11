// The Swedish root layout, for every page at the root.
import type { Metadata } from "next";
import AppShell from "@/site/AppShell";
import { dictionary } from "@/i18n/dictionary";
import { SITE } from "@/site/routes";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: "TheCord",
  description: dictionary.sv.meta.description,
};

export default function SiteLayoutSv({ children }: { children: React.ReactNode }) {
  return <AppShell lang="sv">{children}</AppShell>;
}
