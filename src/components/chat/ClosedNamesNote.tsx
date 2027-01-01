"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

/** Over the messages of a server whose names the owner's device cannot open: what opens them, and the way to new ones if nothing does. */
export default function ClosedNamesNote({ serverId }: { serverId: string }) {
  const { lang, t } = useI18n();
  return (
    <div className="restart-note" role="status" data-closed-names>
      <p>{t.sealedChannels.namesClosed}</p>
      <Link className="btn btn-secondary btn-sm" href={pathTo(lang, "serverSettings", { id: serverId })}>
        {t.serverSettings.rename}
      </Link>
    </div>
  );
}
