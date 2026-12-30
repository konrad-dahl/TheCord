"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useDirect } from "@/components/direct/DirectProvider";
import { useI18n } from "@/i18n/I18nProvider";
import type { Lang } from "@/i18n/dictionary";
import { ENCRYPTED_ONLY } from "@/lib/encrypted-only";
import { directNotification, mentionNotification, shouldNotify, type NotificationContent } from "@/lib/notifications";
import { moveLegacyMutedServers } from "./legacyMutedServers";

/** Raise the browser's notification; a click brings the tab forward and opens the conversation or the channel. */
function show(content: NotificationContent, lang: Lang, open: (path: string) => void) {
  try {
    const notification = new Notification(content.title, { body: content.body, tag: content.tag, lang });
    notification.onclick = () => {
      window.focus();
      open(content.path);
      notification.close();
    };
  } catch {
    // Some browsers (Chrome on Android) make a notification only through a service worker: this one shows none
  }
}

/**
 * Browser notifications for direct messages, mentions and replies. It listens to the person's one user stream (the shared
 * connection in DirectProvider), so a message that arrives is heard the moment it is saved, on any page of the app, and
 * nothing is asked on a timer. A notification is raised only when the person has allowed them in the browser and the tab
 * is in the background (see `shouldNotify`); a direct message the person wrote themselves on another device raises
 * none. Which channel messages reach this stream at all is decided on the server from the person's notification
 * settings (a muted channel sends nothing), so a setting made on another device holds here too. On its first run in a
 * browser it also moves the old browser-only mute list to the account. It renders nothing.
 * In the chat client it raises none for these two: they are of messages the server can read, and there are none of those there.
 * Nothing is replayed: a message that arrived while the stream was down shows in the unread marks, not as a notification.
 */
export default function NotificationBridge({ userId }: { userId: string }) {
  const { subscribe } = useDirect();
  const { lang, t } = useI18n();
  const router = useRouter();

  useEffect(() => {
    void moveLegacyMutedServers();
  }, []);

  useEffect(() => {
    if (ENCRYPTED_ONLY) return;
    return subscribe((signal) => {
      if (signal.type !== "dm.created" && signal.type !== "mention.created") return;
      if (typeof Notification === "undefined") return;
      if (!shouldNotify({ permission: Notification.permission, visibilityState: document.visibilityState })) return;

      let content: NotificationContent;
      if (signal.type === "dm.created") {
        if (signal.message.author?.id === userId) return;
        content = directNotification(signal.message, t, lang);
      } else {
        content = mentionNotification(signal.mention, t, lang);
      }
      show(content, lang, (path) => router.push(path));
    });
  }, [subscribe, userId, lang, t, router]);

  return null;
}
