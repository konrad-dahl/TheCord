"use client";

import { useId, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchWithReverification } from "@/lib/reverify-client";
import { useServerName } from "@/components/chat/SealedNames";

interface ServerTransferFormProps {
  serverId: string;
  serverName: string;
  /** The server is on end-to-end encryption: the name is the opened one, or the placeholder. */
  sealed?: boolean;
  /** The other members of the server, by account: the ones the owner may hand it to. */
  candidates: { id: string; name: string }[];
}

/**
 * The owner's way to hand the server over: pick a member, confirm, and POST /api/servers/[id]/transfer. The member
 * becomes the owner and the person here a moderator, so the page asks again afterwards and reads as a moderator's.
 */
export default function ServerTransferForm({ serverId, serverName, sealed = false, candidates }: ServerTransferFormProps) {
  const router = useRouter();
  const { t, err } = useI18n();
  const s = t.serverSettings;
  const selectId = useId();
  const [userId, setUserId] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = useServerName(serverName, sealed);
  const picked = candidates.find((c) => c.id === userId);

  if (candidates.length === 0) return <p className="settings-lead">{s.transferNobody}</p>;

  const transfer = async (event: FormEvent) => {
    event.preventDefault();
    if (!picked) return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetchWithReverification(`/api/servers/${serverId}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ userId: picked.id }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? err(data.error) : s.transferFailed);
        setBusy(false);
        return;
      }
      // The person is a moderator now: the page asks again and shows what a moderator sees
      router.refresh();
    } catch {
      setError(s.transferFailed);
      setBusy(false);
    }
  };

  return (
    <form className="server-transfer" onSubmit={transfer}>
      <label className="settings-subheading" htmlFor={selectId}>
        {s.transferLabel}
      </label>
      <select
        id={selectId}
        value={userId}
        onChange={(event) => {
          setUserId(event.target.value);
          setConfirming(false);
          setError(null);
        }}
        disabled={busy}
      >
        <option value="">{s.transferPick}</option>
        {candidates.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.name}
          </option>
        ))}
      </select>
      {!confirming && (
        <div className="picture-control-actions">
          <button type="submit" className="btn btn-secondary btn-sm" disabled={!picked}>
            {s.transferButton}
          </button>
        </div>
      )}
      {confirming && picked && (
        <div className="invite-confirm" role="group" aria-label={s.transferTitle}>
          <p className="invite-confirm-text">{s.transferConfirm(picked.name, shown.name)}</p>
          <div className="invite-confirm-actions">
            <button type="submit" className="btn btn-danger btn-sm" disabled={busy}>
              {busy ? s.transferring : s.transferYes}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(false)} disabled={busy}>
              {s.transferNo}
            </button>
          </div>
        </div>
      )}
      <p className={error ? "inline-error" : undefined} role={error ? "alert" : undefined}>
        {error}
      </p>
    </form>
  );
}
