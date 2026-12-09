"use client";

import { useState } from "react";
import Icon from "@/components/Icon";

export default function GdprActions() {
  const [isExporting, setIsExporting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleExportData = async () => {
    setError(null);
    setIsExporting(true);
    try {
      const response = await fetch("/api/user/export", {
        method: "GET",
      });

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
      setError("The export failed. Try again.");
      console.error("Export error:", error);
    } finally {
      setIsExporting(false);
    }
  };

  const handleDeleteAccount = async () => {
    setError(null);
    setIsDeleting(true);
    try {
      const response = await fetch("/api/user/delete", {
        method: "DELETE",
      });

      if (!response.ok) {
        throw new Error("Deletion failed");
      }

      // The account is gone at Clerk too, so the session ends with it. Back to the landing page.
      window.location.href = "/";
    } catch (error) {
      setError("The account was not deleted. Try again.");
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
        <h2 id="settings-export" className="settings-heading">Your data</h2>
        <div className="settings-body">
          <p className="gdpr-text">
            Download your profile, memberships, owned servers and messages as one JSON file.
          </p>
          <button onClick={handleExportData} disabled={isExporting} className="btn btn-secondary">
            {isExporting ? "Exporting..." : "Download my data"}
          </button>
        </div>
      </section>

      <section className="settings-section" aria-labelledby="settings-delete">
        <h2 id="settings-delete" className="settings-heading">Delete account</h2>
        <div className="settings-body">
          <p className="gdpr-text">
            Removes your account here and at Clerk. Servers you own are deleted with their members and
            messages. Your messages in other servers stay, shown as Deleted user.
          </p>

          {!showDeleteConfirm ? (
            <button
              onClick={() => setShowDeleteConfirm(true)}
              className="btn btn-ghost btn-danger-quiet btn-danger-outline"
            >
              Delete account
            </button>
          ) : (
            <div className="danger-panel" role="alert">
              <p className="danger-panel-title">
                <Icon name="warning" /> This cannot be undone
              </p>
              <div className="gdpr-actions">
                <button
                  onClick={() => setShowDeleteConfirm(false)}
                  disabled={isDeleting}
                  className="btn btn-secondary btn-sm"
                >
                  Keep account
                </button>
                <button
                  onClick={handleDeleteAccount}
                  disabled={isDeleting}
                  className="btn btn-danger btn-sm"
                >
                  {isDeleting ? "Deleting..." : "Delete everything"}
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
