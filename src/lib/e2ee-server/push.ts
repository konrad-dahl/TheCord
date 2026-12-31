import { prisma } from "@/lib/prisma";
import { suspendedWhere } from "@/lib/suspension";
import { NOTICE_TEXT, type NoticeLanguage } from "@/lib/content-free-notice";
import { isNotificationLevel } from "@/lib/notification-levels";
import { sendPush, vapidConfig } from "./webpush";
import { MAX_NOTIFY } from "./limits";

/**
 * Web Push to a browser that is closed (audit 2.2.12). The server cannot read a message, so it cannot tell a mention from any other
 * text: the sender's device says who to alert (`notify`, the people the message mentions, or the other person of a direct
 * conversation) and the server alerts those of them who have a device in the group, and only them. Nothing else is learnt from it:
 * the list is used for this one push and never stored.
 *
 * What goes to the push service is the same two words for everyone and every message, `NOTICE_TEXT` in the person's language:
 * no sender, no text, no channel name, no group, no number. The service worker shows them; the person opens TheCord to read.
 */

export type PushLanguage = NoticeLanguage;
export const isPushLanguage = (value: unknown): value is PushLanguage => value === "en" || value === "sv";

/** The payload for one language: a JSON object of the title and the body of the alert, and nothing else. */
export function pushPayload(language: PushLanguage): string {
  const { title, body } = NOTICE_TEXT[language];
  return JSON.stringify({ title, body });
}

const inFlight = new Set<Promise<unknown>>();

/** Resolves when every push started so far has been answered (the push services answer after the message is stored; a test awaits this). */
export async function pushesSettled(): Promise<void> {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
}

interface Announcement {
  group: { id: string; serverId: string | null; channelId: string | null };
  /** The person who sent the message: never alerted to their own message. */
  senderId: string;
  /** The people the sender's device named. */
  notify: readonly string[];
  /** Who has a device in the group and still qualifies for it (the people the stream event goes to). */
  readers: ReadonlySet<string>;
}

/** The people to alert: named, in the group, not the sender, and not muted on the server or the channel. */
async function recipients(a: Announcement): Promise<string[]> {
  const wanted = [...new Set(a.notify)].slice(0, MAX_NOTIFY).filter((id) => id !== a.senderId && a.readers.has(id));
  if (wanted.length === 0 || !a.group.serverId) return wanted;
  const members = await prisma.member.findMany({ where: { serverId: a.group.serverId, userId: { in: wanted } }, select: { id: true, userId: true } });
  const rows = await prisma.notificationSetting.findMany({
    where: { memberId: { in: members.map((m) => m.id) }, OR: [{ channelId: null }, ...(a.group.channelId ? [{ channelId: a.group.channelId }] : [])] },
    select: { memberId: true, channelId: true, level: true },
  });
  const muted = new Set<string>();
  for (const member of members) {
    const own = rows.filter((r) => r.memberId === member.id);
    // A channel follows its own row, else the server's row (notification-levels.ts)
    const level = (own.find((r) => r.channelId !== null) ?? own.find((r) => r.channelId === null))?.level;
    if (isNotificationLevel(level) && level === "MUTED") muted.add(member.userId);
  }
  return wanted.filter((id) => !muted.has(id));
}

/**
 * Tells the browsers of the named people that a message came. Called after the message is stored and the stream has been told; it
 * never throws and never holds the sender's answer back. Does nothing without the VAPID keys.
 */
export function announceToClosedBrowsers(a: Announcement): void {
  const config = vapidConfig();
  if (!config || a.notify.length === 0) return;
  const job = (async () => {
    const people = await recipients(a);
    if (people.length === 0) return;
    // A suspended person keeps their subscription and is sent nothing until the suspension is over
    const subscriptions = await prisma.pushSubscription.findMany({ where: { userId: { in: people }, NOT: { user: suspendedWhere() } } });
    const gone: string[] = [];
    await Promise.all(
      subscriptions.map(async (s) => {
        const language: PushLanguage = isPushLanguage(s.language) ? s.language : "en";
        const result = await sendPush({ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth }, pushPayload(language), config);
        if (result === "gone") gone.push(s.id);
      }),
    );
    if (gone.length > 0) await prisma.pushSubscription.deleteMany({ where: { id: { in: gone } } });
  })().catch((error) => console.error("e2ee push failed", error instanceof Error ? error.message : "unknown"));
  inFlight.add(job);
  void job.finally(() => inFlight.delete(job));
}
