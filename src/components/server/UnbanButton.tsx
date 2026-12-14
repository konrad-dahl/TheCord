"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";

/** Lifts one ban (DELETE /api/servers/[id]/bans/[userId]); the page then asks again, so the person is gone from the list. */
export default function UnbanButton({ serverId, userId, name }: { serverId: string; userId: string; name: string }) {
  const router = useRouter();
  const { t, err } = useI18n();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lift = async () => {
    setPending(true);
    setError(null);
    try {
      const res = await fetch(`/api/servers/${serverId}/bans/${encodeURIComponent(userId)}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? err(data.error) : t.serverSettings.unbanFailed);
        return;
      }
      router.refresh();
    } catch {
      setError(t.serverSettings.unbanFailed);
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        onClick={() => void lift()}
        disabled={pending}
        aria-label={t.serverSettings.unbanName(name)}
      >
        {pending ? t.serverSettings.unbanning : t.serverSettings.unban}
      </button>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
