"use client";

import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";
import { fetchWithReverification } from "@/lib/reverify-client";

export default function GdprActions() {
  const { lang, t, err } = useI18n();
  const [isExporting, setIsExporting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The servers the account owns that have other members: it is not deleted until each is handed over or deleted
  const [blocking, setBlocking] = useState<{ id: string; name: string; otherMembers: number }[]>([]);

  const handleExportData = async () => {
    setError(null);
    setIsExporting(true);
    try {
      const response = await fetch("/api/user/export", {
        method: "GET",
      });

      if (response.status === 429) {
        // Too many exports in the last hour: the answer says so, in the person's language
        const refusal = await response.json().catch(() => null);
        setError(typeof refusal?.error === "string" ? err(refusal.error) : t.settings.exportFailed);
        return;
      }
      if (!response.ok) {
        throw new Error("Export failed");
      }

      const data = await response.json();

      // Create downloadable JSON file
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `thecord-data-export-${new Date().toISOString().split("T")[0]}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      setError(t.settings.exportFailed);
      console.error("Export error:", error);
    } finally {
      setIsExporting(false);
    }
  };

  const handleDeleteAccount = async () => {
    setError(null);
    setBlocking([]);
    setIsDeleting(true);
    try {
      const response = await fetchWithReverification("/api/user/delete", {
        method: "DELETE",
      });

      if (response.status === 409) {
        const data = await response.json().catch(() => ({}));
        if (data.error === "owner_has_members" && Array.isArray(data.servers)) {
          setBlocking(data.servers);
          setShowDeleteConfirm(false);
          setIsDeleting(false);
          return;
        }
      }
      if (!response.ok) {
        throw new Error("Deletion failed");
      }

      // The account is gone at Clerk too, so the session ends with it. Back to the landing page.
      window.location.href = pathTo(lang, "home");
    } catch (error) {
      setError(t.settings.deleteFailed);
      console.error("Deletion error:", error);
      setIsDeleting(false);
    }
  };

  return (
    <>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}

      <section className="settings-section" aria-labelledby="settings-export">
        <h2 id="settings-export" className="settings-heading">{t.settings.yourData}</h2>
        <div className="settings-body">
          <p className="gdpr-text">
            {t.settings.exportText}
          </p>
          <button onClick={handleExportData} disabled={isExporting} className="btn btn-secondary">
            {isExporting ? t.settings.exporting : t.settings.exportButton}
          </button>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="settings-delete">
        <h2 id="settings-delete" className="settings-heading">{t.settings.deleteTitle}</h2>
        <div className="settings-body">
          <p className="gdpr-text">
            {t.settings.deleteText}
          </p>

          {blocking.length > 0 && (
            <div className="danger-panel" role="alert">
              <p className="danger-panel-title">
                <Icon name="warning" /> {t.settings.deleteBlockedTitle}
              </p>
              <p className="gdpr-text">{t.settings.deleteBlockedText}</p>
              <ul className="owned-servers">
                {blocking.map((server) => (
                  <li key={server.id}>
                    <Link href={pathTo(lang, "serverSettings", { id: server.id })} aria-label={t.settings.deleteBlockedOpen(server.name || t.sealedChannels.serverNameLocked)}>
                      {server.name || t.sealedChannels.serverNameLocked}
                    </Link>{" "}
                    <span className="owned-servers-meta">{t.settings.deleteBlockedMembers(server.otherMembers)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!showDeleteConfirm ? (
            <button
              onClick={() => setShowDeleteConfirm(true)}
              className="btn btn-ghost btn-danger-quiet btn-danger-outline"
            >
              {t.settings.deleteButton}
            </button>
          ) : (
            <div className="danger-panel" role="alert">
              <p className="danger-panel-title">
                <Icon name="warning" /> {t.settings.irreversible}
              </p>
              <div className="gdpr-actions">
                <button
                  onClick={() => setShowDeleteConfirm(false)}
                  disabled={isDeleting}
                  className="btn btn-secondary btn-sm"
                >
                  {t.settings.keepAccount}
                </button>
                <button
                  onClick={handleDeleteAccount}
                  disabled={isDeleting}
                  className="btn btn-danger btn-sm"
                >
                  {isDeleting ? t.settings.deleting : t.settings.deleteEverything}
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
