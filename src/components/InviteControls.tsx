"use client";

import { useState } from "react";
import CopyInviteButton from "@/components/CopyInviteButton";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";
import { fetchWithReverification } from "@/lib/reverify-client";

interface InviteControlsProps {
  serverId: string;
  inviteCode: string;
  /** Called with the new code once the server has replaced it, so a list that holds the code can keep it. */
  onChange?: (inviteCode: string) => void;
  disabled?: boolean;
}

/**
 * The copy button of an owner or a moderator with a New link button beside it. New link asks first (the old link stops
 * working), then POSTs /api/servers/[id]/invite/regenerate, and the copy button copies the new link from then on.
 */
export default function InviteControls({ serverId, inviteCode, onChange, disabled }: InviteControlsProps) {
  const { lang, t, err } = useI18n();
  const [code, setCode] = useState(inviteCode);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  // A code that came down from the page (a refresh) wins over the one held here
  const [seen, setSeen] = useState(inviteCode);
  if (seen !== inviteCode) {
    setSeen(inviteCode);
    setCode(inviteCode);
  }

  const replace = async () => {
    setPending(true);
    setError(null);
    try {
      const res = await fetchWithReverification(`/api/servers/${serverId}/invite/regenerate`, { method: "POST", credentials: "include" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.inviteCode !== "string") {
        setError(typeof data.error === "string" ? err(data.error) : t.servers.newLinkFailed);
        return;
      }
      // `seen` keeps the last code the page handed down, so a page that does not pass the new one back (the side
      // panel) does not undo the replacement on the next render
      setCode(data.inviteCode);
      setConfirming(false);
      setDone(true);
      onChange?.(data.inviteCode);
    } catch {
      setError(t.servers.newLinkFailed);
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <CopyInviteButton inviteCode={code} disabled={disabled || pending} />
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => {
          setConfirming(true);
          setDone(false);
          setError(null);
        }}
        disabled={disabled || pending || confirming}
        aria-expanded={confirming}
      >
        {t.servers.newLink}
      </button>
      {confirming && (
        <div className="invite-confirm" role="group" aria-label={t.servers.newLink}>
          <p className="invite-confirm-text">{t.servers.newLinkConfirm}</p>
          <div className="invite-confirm-actions">
            <button type="button" className="btn btn-danger btn-sm" onClick={() => void replace()} disabled={pending}>
              {pending ? t.servers.newLinkWorking : t.servers.newLinkYes}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(false)} disabled={pending}>
              {t.servers.newLinkNo}
            </button>
          </div>
        </div>
      )}
      {done && (
        <p className="invite-done" role="status">
          {t.servers.newLinkDone} <code className="invite-done-link">{`${window.location.origin}${pathTo(lang, "invite", { code })}`}</code>
        </p>
      )}
      {error && (
        <p className="inline-error invite-confirm-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
