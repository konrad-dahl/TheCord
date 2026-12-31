// What each chat address reads from /api/chat, and the hook that reads it. The shell is one file for every address, so the page the
// person is on is the address bar: its path names the screen (src/site/routes), the screen's endpoint answers with `kind`, and a
// change of address, a call to router.refresh() or the retry button are the only things that read again. Nothing polls.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Lang } from "@/i18n/dictionary";
import { MESSAGE_PARAM } from "@/lib/message-link";
import { langOf, matchRoute, type RouteKey } from "@/site/routes";

/** The screen an address is, with the endpoint that answers for it. `family` keeps what is on show while the address moves inside one. */
export interface Screen {
  key: Extract<RouteKey, "servers" | "server" | "serverSettings" | "serverReports" | "channel" | "messages" | "conversation">;
  params: Record<string, string>;
  lang: Lang;
  url: string;
  family: string;
}

const SCREENS = new Set<string>(["servers", "server", "serverSettings", "serverReports", "channel", "messages", "conversation"]);

/** An address with no trailing slash, as the proxy reads one (a path of the chat pages is never written with it). */
export function cleanPath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

/** The screen a path and query name, or null when the path is none of the chat client's screens (the missing page). */
export function screenOf(pathname: string, search: string): Screen | null {
  const path = cleanPath(pathname);
  const lang = langOf(path);
  const hit = matchRoute(lang, path);
  if (!hit || !SCREENS.has(hit.key)) return null;
  const key = hit.key as Screen["key"];
  const { id, channelId } = hit.params;
  const query = new URLSearchParams({ lang });
  let url: string;
  let family: string;
  switch (key) {
    case "servers":
      url = "/api/chat/servers";
      family = "servers";
      break;
    case "server":
      url = `/api/chat/servers/${id}`;
      family = `server:${id}`;
      break;
    case "serverSettings": {
      // The moderation log pages backwards: `before` is the id of the last entry of the page before. A page of it is a family of its own,
      // so a move to the settings never shows the server's channel data (another shape) while it waits
      url = `/api/chat/servers/${id}/settings`;
      family = `settings:${id}`;
      const before = new URLSearchParams(search).get("before");
      if (before) url += `?${new URLSearchParams({ before })}`;
      return { key, params: hit.params, lang, url, family };
    }
    case "serverReports": {
      // `show=handled` is the handled tab; anything else is the open one, as the page reads it
      url = `/api/chat/servers/${id}/reports`;
      family = `reports:${id}`;
      if (new URLSearchParams(search).get("show") === "handled") url += "?show=handled";
      return { key, params: hit.params, lang, url, family };
    }
    case "channel":
      url = `/api/chat/servers/${id}/channels/${channelId}`;
      family = `server:${id}`;
      for (const value of new URLSearchParams(search).getAll(MESSAGE_PARAM)) query.append(MESSAGE_PARAM, value);
      break;
    case "messages":
      url = "/api/chat/conversations";
      family = "messages";
      break;
    default:
      url = `/api/chat/conversations/${id}`;
      family = "messages";
  }
  // The conversations' routes take no language (their texts are the person's own); the others word what they send in it
  return { key, params: hit.params, lang, url: key === "messages" || key === "conversation" ? url : `${url}?${query}`, family };
}

type Read<T> =
  | { status: "ready"; data: T; url: string; family: string }
  | { status: "failed"; url: string };

export type Reading<T> = { status: "loading" } | { status: "failed"; retry: () => void } | { status: "ready"; data: T };

/**
 * Reads `url` as JSON. A 401 calls `onSignedOut` (the person is sent to /chat-start), and so does the 403 of a suspended account:
 * the way in ends at the main origin's start page, which says why. While the address moves to another one of the
 * same `family` the answer on show stays until the new one arrives, as a soft navigation keeps the page, so a workspace that
 * lives across channels is not torn down; another family shows `loading`. `reload` reads the same address again and keeps what is
 * on show, and a reload that fails leaves it there.
 */
export function useChatJson<T>(url: string | null, family: string, onSignedOut: () => void): { reading: Reading<T>; reload: () => void } {
  const [read, setRead] = useState<Read<T> | null>(null);
  const [version, setVersion] = useState(0);
  const signedOut = useRef(onSignedOut);
  useEffect(() => {
    signedOut.current = onSignedOut;
  });

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    (async () => {
      try {
        const response = await fetch(url, { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" }, signal: controller.signal });
        if (response.status === 401) return signedOut.current();
        if (response.status === 403 && (await response.json().catch(() => null))?.error === "account_suspended") return signedOut.current();
        if (!response.ok) throw new Error(`${url}: ${response.status}`);
        const data = (await response.json()) as T;
        setRead({ status: "ready", data, url, family });
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("Chat client read failed:", error);
        // What is on show for this address stays when a refresh fails; only a screen with nothing to show says it failed
        setRead((prev) => (prev?.status === "ready" && (prev.url === url || prev.family === family) ? prev : { status: "failed", url }));
      }
    })();
    return () => controller.abort();
  }, [url, family, version]);

  const reload = useCallback(() => {
    // A screen that failed shows the loading state again while it is read
    setRead((prev) => (prev?.status === "failed" ? null : prev));
    setVersion((n) => n + 1);
  }, []);
  let reading: Reading<T> = { status: "loading" };
  if (url && read) {
    if (read.status === "ready" && (read.url === url || read.family === family)) reading = { status: "ready", data: read.data };
    else if (read.status === "failed" && read.url === url) reading = { status: "failed", retry: reload };
  }
  return { reading, reload };
}
