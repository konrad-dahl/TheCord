"use client";

import { useEffect } from "react";
import { titleWithMentions } from "@/lib/realtime/unread";

/**
 * Puts the mention total in front of the browser tab's title while it is above zero: "(3) TheCord". The page's own
 * title stays behind it, and the prefix goes when the total reaches zero or the page is left.
 */
export function useMentionTitle(mentions: number, deps: readonly unknown[] = []) {
  useEffect(() => {
    document.title = titleWithMentions(document.title, mentions);
    // `deps` lets a page re-apply it after the framework rewrote the title (a move to another channel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mentions, ...deps]);

  useEffect(() => {
    return () => {
      document.title = titleWithMentions(document.title, 0);
    };
  }, []);
}
