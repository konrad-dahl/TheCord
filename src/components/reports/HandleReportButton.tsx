"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";

/** Marks one report handled (PATCH /api/reports/[id]); the page then asks again, so the report moves to the handled list. */
export default function HandleReportButton({ reportId }: { reportId: string }) {
  const { t, err } = useI18n();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mark = async () => {
    setPending(true);
    setError(null);
    try {
      const res = await fetch(`/api/reports/${encodeURIComponent(reportId)}`, { method: "PATCH", credentials: "include" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === "string" ? err(data.error) : t.safety.markFailed);
        return;
      }
      router.refresh();
    } catch {
      setError(t.safety.markFailed);
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void mark()} disabled={pending}>
        {pending ? t.safety.marking : t.safety.markHandled}
      </button>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
