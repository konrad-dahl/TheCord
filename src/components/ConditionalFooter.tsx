"use client";

import { usePathname } from "next/navigation";
import Footer from "./Footer";
import { langOf, matchRoute } from "@/site/routes";

export default function ConditionalFooter({ signedIn }: { signedIn: boolean }) {
  const pathname = usePathname();

  // Hide footer on chat pages: a server and each of its channels
  const key = pathname ? matchRoute(langOf(pathname), pathname)?.key : undefined;
  const hidFooter = key === "server" || key === "channel";

  if (hidFooter) {
    return null;
  }

  return <Footer signedIn={signedIn} />;
}
