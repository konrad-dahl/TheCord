"use client";

import { usePathname } from "next/navigation";
import Footer from "./Footer";
import { langOf, matchRoute } from "@/site/routes";

export default function ConditionalFooter({ signedIn }: { signedIn: boolean }) {
  const pathname = usePathname();

  // Hide footer on chat pages
  const hidFooter = pathname ? matchRoute(langOf(pathname), pathname)?.key === "server" : false;

  if (hidFooter) {
    return null;
  }

  return <Footer signedIn={signedIn} />;
}
