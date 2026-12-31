"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";
import type { CutoverStatus } from "@/lib/legacy-cutover";

/**
 * Where a server stands in its switch to end-to-end encryption, for its owner. There is nothing to press: the owner's device seals
 * the names when the server is opened (`sealNewServer`), and the panel says whether that has happened. A server whose owner had the
 * readable messages from before the encryption deleted also says when, and until when the backups hold them.
 */
export default function ServerEncryptionPanel({ serverId, status }: { serverId: string; status: CutoverStatus }) {
  const { lang, t } = useI18n();
  const e = t.encryption;
  const when = (iso: string) => new Date(iso).toLocaleString(t.dateLocale, { day: "numeric", month: "short", year: "numeric" });

  if (!status.frozen) {
    return (
      <div className="server-encryption encryption-settled">
        <p className="settings-lead">{e.namesPending}</p>
        <Link href={pathTo(lang, "server", { id: serverId })} className="btn btn-secondary btn-sm">
          {e.openToSeal}
        </Link>
      </div>
    );
  }

  return (
    <div className="server-encryption encryption-settled">
      <p className="settings-lead">{status.enabledAt && e.switchedOn(when(status.enabledAt))}</p>
      {status.purgedAt ? (
        <>
          <p className="settings-lead">{e.purgedOn(when(status.purgedAt))}</p>
          <p className="settings-lead">{status.backupsRolled ? e.backupsRolled : status.backupsRollAt && e.backupsHold(when(status.backupsRollAt))}</p>
        </>
      ) : (
        <p className="settings-lead">{e.namesSealed}</p>
      )}
    </div>
  );
}
