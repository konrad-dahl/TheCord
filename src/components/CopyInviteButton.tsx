"use client";

import { useEffect, useRef, useState } from "react";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

/** Copies the invite link of a server, in the language of the page, and says so for two seconds. */
export default function CopyInviteButton({ inviteCode, disabled }: { inviteCode: string; disabled?: boolean }) {
  const { lang, t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = () => {
    const url = `${window.location.origin}${pathTo(lang, "invite", { code: inviteCode })}`;
    navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  };

  return (
    <button type="button" className="btn btn-secondary btn-sm" onClick={copy} disabled={disabled}>
      {copied ? (
        <>
          <Icon name="check" /> {t.servers.linkCopied}
        </>
      ) : (
        t.servers.copyLink
      )}
    </button>
  );
}
