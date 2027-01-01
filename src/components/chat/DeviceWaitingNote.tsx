"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/I18nProvider";
import { ENCRYPTION_SECTION } from "@/site/anchors";
import { pathTo } from "@/site/routes";

/** Over the messages of a server while a new device of the person's own asks to be added: the way to where its code is typed. */
export default function DeviceWaitingNote({ waiting }: { waiting: number }) {
  const { lang, t } = useI18n();
  if (waiting <= 0) return null;
  return (
    <div className="restart-note" role="status" data-device-waiting>
      <p>{t.e2ee.approveElsewhere}</p>
      <Link className="btn btn-secondary btn-sm" href={`${pathTo(lang, "messages")}#${ENCRYPTION_SECTION}`}>
        {t.e2ee.approveOpen}
      </Link>
    </div>
  );
}
