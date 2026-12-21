"use client";

import { usePathname } from "next/navigation";
import Footer from "./Footer";
import { langOf, matchRoute } from "@/site/routes";

export default function ConditionalFooter({ signedIn }: { signedIn: boolean }) {
  const pathname = usePathname();

  // Hide footer on chat pages: a server and each of its channels, the list of conversations and a conversation
  const key = pathname ? matchRoute(langOf(pathname), pathname)?.key : undefined;
  const hidFooter = key === "server" || key === "channel" || key === "messages" || key === "conversation";

  if (hidFooter) {
    return null;
  }

  return <Footer signedIn={signedIn} />;
}
