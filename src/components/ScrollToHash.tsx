"use client";

import { useLayoutEffect } from "react";

/**
 * Shows the part of the page the address names (`#<id>`) once it is drawn. The browser does it by itself only for what is there when the
 * address is opened, and the chat client draws its pages after that.
 */
export default function ScrollToHash({ id }: { id: string }) {
  useLayoutEffect(() => {
    if (window.location.hash === `#${id}`) document.getElementById(id)?.scrollIntoView?.();
  }, [id]);
  return null;
}
