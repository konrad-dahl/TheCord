"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

/**
 * Over the messages while this device has refused a change to the server's group (lib/e2ee/changes.ts). The group cannot move on
 * here, so the owner is offered the restart, which is in the server's settings.
 */
export default function RefusedChangeNote({ serverId, owner }: { serverId: string; owner: boolean }) {
  const { lang, t } = useI18n();
  const s = t.sealedChannels;
  return (
    <div className="restart-note" role="alert" data-refused-change>
      <p>
        {s.refusedChange} {owner ? s.refusedOwner : s.refusedMember}
      </p>
      {owner && (
        <Link className="btn btn-secondary btn-sm" href={`${pathTo(lang, "serverSettings", { id: serverId })}#restart-heading`}>
          {t.encryptionRestart.title}
        </Link>
      )}
    </div>
  );
}
