"use client";

import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { pathTo } from "@/site/routes";
import { fetchWithReverification } from "@/lib/reverify-client";
import SignOutButton, { SignOutNow } from "@/components/auth/SignOutButton";

/** The two deletions: `data` removes what TheCord holds and keeps the shared sign-in, `signIn` deletes that too. */
type Choice = "data" | "signIn";

/** `away`: a person who is let nowhere else (off the tester list, or suspended), so no server's settings can be opened to hand it over. */
export default function GdprActions({ away }: { away?: "offList" | "suspended" }) {
  const { lang, t, err } = useI18n();
  const [isExporting, setIsExporting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  // Which deletion is being confirmed, one at a time
  const [confirming, setConfirming] = useState<Choice | null>(null);
  const [dataDeleted, setDataDeleted] = useState(false);
  // Deleting the sign-in too got as far as the data: what is left is the sign-in, and nothing more can be asked from this session
  const [signInLeft, setSignInLeft] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The servers the account owns that have other members: it is not deleted until each is handed over or deleted
  const [blocking, setBlocking] = useState<{ id: string; name: string; otherMembers: number }[]>([]);

  const handleExportData = async () => {
    setError(null);
    setIsExporting(true);
    try {
      const response = await fetchWithReverification("/api/user/export", {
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

  const handleDelete = async (choice: Choice) => {
    setError(null);
    setBlocking([]);
    setIsDeleting(true);
    try {
      const response = await fetchWithReverification(choice === "data" ? "/api/user/data" : "/api/user/delete", {
        method: "DELETE",
      });

      if (response.status === 409) {
        const data = await response.json().catch(() => ({}));
        if (data.error === "owner_has_members" && Array.isArray(data.servers)) {
          setBlocking(data.servers);
          setConfirming(null);
          setIsDeleting(false);
          return;
        }
      }
      if (response.status === 502) {
        const data = await response.json().catch(() => ({}));
        if (data.error === "sign_in_not_deleted") {
          // The buttons stay off: the rows that would answer them are gone
          setSignInLeft(true);
          setConfirming(null);
          return;
        }
      }
      if (!response.ok) {
        throw new Error("Deletion failed");
      }

      // With the data gone and the sign-in kept, the browser still has to be signed out
      if (choice === "data") setDataDeleted(true);
      // The account is gone at Clerk too, so the session ends with it. Back to the landing page.
      else window.location.assign(pathTo(lang, "home"));
    } catch (error) {
      setError(choice === "data" ? t.settings.deleteDataFailed : t.settings.deleteFailed);
      console.error("Deletion error:", error);
      setIsDeleting(false);
    }
  };

  const choices = [
    {
      choice: "data" as const,
      title: t.settings.deleteDataTitle,
      text: away === "suspended" ? t.suspension.deleteDataText : t.settings.deleteDataText,
      open: t.settings.deleteDataButton,
      warning: t.settings.deleteDataWarning,
      keep: t.settings.keepData,
      confirm: t.settings.deleteDataConfirm,
    },
    {
      choice: "signIn" as const,
      title: t.settings.deleteSignInTitle,
      text: t.settings.deleteSignInText,
      open: t.settings.deleteButton,
      warning: t.settings.deleteSignInWarning,
      keep: t.settings.keepAccount,
      confirm: t.settings.deleteEverything,
    },
  ];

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
          <button onClick={handleExportData} disabled={isExporting || signInLeft} className="btn btn-secondary">
            {isExporting ? t.settings.exporting : t.settings.exportButton}
          </button>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="settings-delete">
        <h2 id="settings-delete" className="settings-heading">{t.settings.deleteTitle}</h2>
        <div className="settings-body">
          <p className="gdpr-text">
            <strong>{t.settings.deleteShared}</strong>
          </p>
          <p className="gdpr-text">
            {t.settings.deleteText}
          </p>

          {away === "suspended" && <p className="gdpr-text">{t.suspension.deleteKeeps}</p>}

          {blocking.length > 0 && (
            <div className="danger-panel" role="alert">
              <p className="danger-panel-title">
                <Icon name="warning" /> {t.settings.deleteBlockedTitle}
              </p>
              <p className="gdpr-text">{away === "suspended" ? t.suspension.ownedText : away ? t.settings.offListBlockedText : t.settings.deleteBlockedText}</p>
              <ul className="owned-servers">
                {blocking.map((server) => (
                  <li key={server.id}>
                    {away ? (
                      server.name || t.sealedChannels.serverNameLocked
                    ) : (
                      <Link href={pathTo(lang, "serverSettings", { id: server.id })} aria-label={t.settings.deleteBlockedOpen(server.name || t.sealedChannels.serverNameLocked)}>
                        {server.name || t.sealedChannels.serverNameLocked}
                      </Link>
                    )}{" "}
                    <span className="owned-servers-meta">{t.settings.deleteBlockedMembers(server.otherMembers)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {choices.map((option) => (
            <div key={option.choice} className="delete-choice">
              <h3 className="settings-subheading">{option.title}</h3>
              <p className="gdpr-text">{option.text}</p>
              {confirming !== option.choice ? (
                <button
                  type="button"
                  onClick={() => setConfirming(option.choice)}
                  disabled={isDeleting}
                  className="btn btn-ghost btn-danger-quiet btn-danger-outline"
                >
                  {option.open}
                </button>
              ) : (
                <div className="danger-panel" role="alert">
                  <p className="danger-panel-title">
                    <Icon name="warning" /> {t.settings.irreversible}
                  </p>
                  <p className="gdpr-text">{option.warning}</p>
                  <div className="gdpr-actions">
                    <button type="button" onClick={() => setConfirming(null)} disabled={isDeleting} className="btn btn-secondary btn-sm">
                      {option.keep}
                    </button>
                    <button type="button" onClick={() => handleDelete(option.choice)} disabled={isDeleting} className="btn btn-danger btn-sm">
                      {isDeleting ? t.settings.deleting : option.confirm}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
          {signInLeft && (
            <div className="danger-panel" role="alert">
              <p className="gdpr-text">{away ? t.settings.offListSignInLeft : t.settings.deleteSignInLeft}</p>
              <div className="gdpr-actions">
                <SignOutButton />
              </div>
            </div>
          )}
          {dataDeleted && <SignOutNow />}
        </div>
      </section>
    </>
  );
}
