"use client";

import { useState } from "react";
import Avatar from "@/components/Avatar";
import LocalTime from "@/components/LocalTime";
import { useI18n } from "@/i18n/I18nProvider";

export interface PendingPerson {
  userId: string;
  name: string;
  avatarId: string | null;
  requestedAt: string;
}

/**
 * The switch that makes a server ask before people join, and the list of the people waiting, each with Accept and Refuse. It is in
 * the server's settings, which the owner and the moderators open. A decision goes to the server and the person leaves the list;
 * a person who is accepted is a guest from then on.
 */
export default function JoinApproval({ serverId, requireApproval, pending }: { serverId: string; requireApproval: boolean; pending: PendingPerson[] }) {
  const { t, err } = useI18n();
  const s = t.serverSettings;
  const [required, setRequired] = useState(requireApproval);
  const [waiting, setWaiting] = useState(pending);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = async (key: string, url: string, init: RequestInit): Promise<boolean> => {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch(url, { ...init, credentials: "include", headers: { "Content-Type": "application/json" } });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? err(data.error) : s.approvalFailed);
        return false;
      }
      return true;
    } catch {
      setError(s.approvalFailed);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const toggle = async () => {
    const next = !required;
    if (await call("switch", `/api/servers/${serverId}/join-approval`, { method: "PUT", body: JSON.stringify({ required: next }) })) setRequired(next);
  };

  const decide = async (person: PendingPerson, decision: "accept" | "refuse") => {
    const ok = await call(person.userId, `/api/servers/${serverId}/join-requests/${encodeURIComponent(person.userId)}`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    });
    if (ok) setWaiting((list) => list.filter((entry) => entry.userId !== person.userId));
  };

  return (
    <div className="settings-body">
      <p className="settings-lead">{s.approvalLead}</p>
      <label className="switch-field">
        <span>{s.approvalSwitch}</span>
        <button
          type="button"
          role="switch"
          aria-checked={required}
          aria-label={s.approvalSwitch}
          className={`switch ${required ? "active" : ""}`}
          onClick={() => void toggle()}
          disabled={busy !== null}
        >
          <span className="switch-knob" />
        </button>
      </label>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <p className="audit-empty" role="status">
        {s.approvalPending(waiting.length)}
      </p>
      {waiting.length > 0 && (
        <ul className="join-requests" aria-label={s.approvalList}>
          {waiting.map((person) => (
            <li key={person.userId} className="join-request">
              <Avatar className="avatar avatar-sm" name={person.name} tintId={person.userId} pictureId={person.avatarId} />
              <p className="join-request-name">
                {person.name} <span className="blocked-meta"><LocalTime iso={person.requestedAt} /></span>
              </p>
              <div className="join-request-actions">
                <button type="button" className="btn btn-sm" onClick={() => void decide(person, "accept")} disabled={busy !== null} aria-label={`${s.approvalAccept} ${person.name}`}>
                  {s.approvalAccept}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void decide(person, "refuse")} disabled={busy !== null} aria-label={`${s.approvalRefuse} ${person.name}`}>
                  {s.approvalRefuse}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
