"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useServerName } from "@/components/chat/SealedNames";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";

interface LeaveServerButtonProps {
  serverId: string;
  serverName: string;
  /** The name is sealed on the members' devices (a server on end-to-end encryption): the question uses the name this device opened. */
  nameSealed?: boolean;
  /** The person's own membership: leaving is DELETE on this row. */
  memberId: string;
}

/**
 * Leave in the server's menu, for a guest or a moderator. It asks first, then deletes the person's own membership
 * (DELETE /api/servers/[id]/members/[memberId]) and takes them to the list of servers. A mistaken press costs nothing
 * that an invite link does not give back: there is no ban and no mark.
 */
export default function LeaveServerButton({ serverId, serverName, nameSealed = false, memberId }: LeaveServerButtonProps) {
  const router = useRouter();
  const { lang, t, err } = useI18n();
  const shownName = useServerName(serverName, nameSealed).name;
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const leave = async () => {
    setPending(true);
    setError(null);
    try {
      const res = await fetch(`/api/servers/${serverId}/members/${memberId}`, { method: "DELETE", credentials: "include" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error === "owner_must_transfer" ? t.server.leaveOwner : typeof data.error === "string" ? err(data.error) : t.server.leaveFailed);
        setPending(false);
        return;
      }
      router.push(pathTo(lang, "servers"));
      router.refresh();
    } catch {
      setError(t.server.leaveFailed);
      setPending(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => {
          setConfirming(true);
          setError(null);
        }}
        disabled={pending || confirming}
        aria-expanded={confirming}
      >
        {t.server.leave}
      </button>
      {confirming && (
        <div className="invite-confirm" role="group" aria-label={t.server.leave}>
          <p className="invite-confirm-text">{t.server.leaveConfirm(shownName)}</p>
          <div className="invite-confirm-actions">
            <button type="button" className="btn btn-danger btn-sm" onClick={() => void leave()} disabled={pending}>
              {pending ? t.server.leaving : t.server.leaveYes}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(false)} disabled={pending}>
              {t.server.leaveNo}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="inline-error invite-confirm-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
