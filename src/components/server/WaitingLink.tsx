"use client";

import Link from "next/link";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { APPROVAL_SECTION } from "@/site/anchors";
import { pathTo } from "@/site/routes";
import { useWaiting } from "./useWaiting";

/**
 * The line that says how many people wait to be let into a server, and leads to where they are approved. It is drawn only for the owner and the
 * moderators, and only while somebody waits.
 */
export function WaitingCount({ serverId, waiting }: { serverId: string; waiting: number }) {
  const { lang, t } = useI18n();
  if (waiting <= 0) return null;
  return (
    <Link href={`${pathTo(lang, "serverSettings", { id: serverId })}#${APPROVAL_SECTION}`} prefetch={false} className="waiting-link">
      <Icon name="users" size={16} />
      <span>{t.servers.waiting(waiting)}</span>
      <Icon name="chevron-right" size={16} />
    </Link>
  );
}

/** The same line for the page of one server, kept up to date by the person's own stream. `waiting` is null for whoever may not let people in. */
export default function WaitingLink({ serverId, waiting }: { serverId: string; waiting: number | null }) {
  const now = useWaiting(waiting === null ? {} : { [serverId]: waiting });
  return <WaitingCount serverId={serverId} waiting={now[serverId] ?? 0} />;
}
