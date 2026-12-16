// The root layout of the chat origin's en pages: the same as the main origin's, in a frame with no Clerk in it.
import type { Metadata } from "next";
import ChatShell from "@/site/ChatShell";
import { dictionary } from "@/i18n/dictionary";
import { SITE } from "@/site/routes";
import { siteViewport } from "@/site/viewport";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: "TheCord",
  description: dictionary.en.meta.description,
};

export const viewport = siteViewport;

export default function ChatLayout({ children }: { children: React.ReactNode }) {
  return <ChatShell lang="en">{children}</ChatShell>;
}
