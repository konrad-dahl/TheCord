"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Avatar from "@/components/Avatar";
import LocalTime from "@/components/LocalTime";
import { useI18n } from "@/i18n/I18nProvider";
import type { BlockedPerson } from "@/lib/blocks";

/** The people the viewer has blocked, each with the button that takes the block back. Settings holds it. */
export default function BlockedPeople({ people }: { people: BlockedPerson[] }) {
  const { t, err } = useI18n();
  const router = useRouter();
  const [list, setList] = useState(people);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const unblock = async (id: string) => {
    setPendingId(id);
    setError(null);
    try {
      const res = await fetch(`/api/blocks/${encodeURIComponent(id)}`, { method: "DELETE", credentials: "include" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? err(data.error) : t.safety.unblockFailed);
        return;
      }
      setList((prev) => prev.filter((person) => person.user.id !== id));
      router.refresh();
    } catch {
      setError(t.safety.unblockFailed);
    } finally {
      setPendingId(null);
    }
  };

  return (
    <div className="settings-body">
      <p className="settings-lead">{t.safety.settingsLead}</p>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {list.length === 0 ? (
        <p className="audit-empty">{t.safety.settingsEmpty}</p>
      ) : (
        <ul className="blocked-list" aria-label={t.safety.settingsListLabel}>
          {list.map((person) => (
            <li key={person.user.id} className="blocked-item">
              <Avatar className="avatar avatar-sm" name={person.user.name} tintId={person.user.id} pictureId={person.user.avatarId} />
              <div className="blocked-text">
                <p className="blocked-name">{person.user.name}</p>
                <p className="blocked-meta">
                  {t.safety.blockedOn} <LocalTime iso={person.blockedAt} />
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void unblock(person.user.id)}
                disabled={pendingId === person.user.id}
                aria-label={`${t.safety.unblock} ${person.user.name}`}
              >
                {pendingId === person.user.id ? t.safety.unblocking : t.safety.unblock}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
