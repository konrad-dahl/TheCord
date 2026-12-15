"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchWithReverification } from "@/lib/reverify-client";
import { post } from "@/lib/second-factor-client";
import BackupCodes from "@/components/auth/BackupCodes";
import CodeForm from "@/components/auth/CodeForm";
import PasskeyAdd from "@/components/auth/PasskeyAdd";
import TotpSetup from "@/components/auth/TotpSetup";
import { factorMessage } from "@/components/auth/second-factor-errors";

export type PasskeyItem = { id: string; name: string; createdAt: string; lastUsedAt: string | null; backedUp: boolean };

const MAX_PASSKEYS = 10;

/** Settings: the authenticator app (set up, backup codes, turn off) and the passkeys (list, add, remove). */
export default function TwoStepSettings({ totp, backupCodesLeft, passkeys }: { totp: boolean; backupCodesLeft: number; passkeys: PasskeyItem[] }) {
  const router = useRouter();
  const { t } = useI18n();
  const s = t.secondFactor;
  const [, startTransition] = useTransition();
  const refresh = () => startTransition(() => router.refresh());
  const [panel, setPanel] = useState<"regenerate" | "disable" | null>(null);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const date = (iso: string) => new Date(iso).toLocaleDateString(t.dateLocale, { day: "numeric", month: "long", year: "numeric" });

  const remove = async (item: PasskeyItem) => {
    setRemoving(item.id);
    setError(null);
    try {
      const response = await fetchWithReverification(`/api/user/second-factor/passkeys/${encodeURIComponent(item.id)}`, { method: "DELETE" });
      if (!response.ok) throw new Error(`Removal failed: ${response.status}`);
      refresh();
    } catch (failure) {
      console.error("Passkey removal failed:", failure);
      setError(s.failed);
    } finally {
      setRemoving(null);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="settings-two-step">
      <h2 id="settings-two-step" className="settings-heading">
        {s.settingsTitle}
      </h2>
      <div className="settings-body factor-settings">
        <p className="settings-lead">{s.settingsLead}</p>
        {notice && (
          <p className="factor-notice" role="status">
            {notice}
          </p>
        )}
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}

        <div className="factor-block">
          <h3 className="settings-subheading">
            {s.totpTitle} <span className={totp ? "factor-badge factor-badge-on" : "factor-badge"}>{totp ? s.totpOn : s.totpOff}</span>
          </h3>
          {!totp && <TotpSetup onDone={refresh} />}
          {totp && newCodes && (
            <BackupCodes
              codes={newCodes}
              onSaved={() => {
                setNewCodes(null);
                refresh();
              }}
            />
          )}
          {totp && !newCodes && (
            <>
              <p className="settings-lead">{s.backupLeft(backupCodesLeft)}</p>
              <div className="factor-actions">
                <button type="button" className="btn btn-secondary btn-sm" aria-expanded={panel === "regenerate"} onClick={() => setPanel(panel === "regenerate" ? null : "regenerate")}>
                  {s.backupRegenerate}
                </button>
                <button type="button" className="btn btn-ghost btn-danger-quiet btn-sm" aria-expanded={panel === "disable"} onClick={() => setPanel(panel === "disable" ? null : "disable")}>
                  {s.disable}
                </button>
              </div>
              {panel === "regenerate" && (
                <>
                  <p className="settings-lead">{s.backupRegenerateLead}</p>
                  <CodeForm
                    autoFocus
                    submitLabel={s.backupRegenerate}
                    onSubmit={async (code) => {
                      const reply = await post<{ backupCodes: string[] }>("/backup-codes", { code });
                      if (!reply.ok) return factorMessage(t, reply);
                      setPanel(null);
                      setNewCodes(reply.data.backupCodes);
                      return null;
                    }}
                  />
                </>
              )}
              {panel === "disable" && (
                <>
                  <p className="settings-lead">{s.disableLead}</p>
                  <CodeForm
                    autoFocus
                    danger
                    submitLabel={s.disable}
                    onSubmit={async (code) => {
                      const reply = await post("/totp/disable", { code });
                      if (!reply.ok) return factorMessage(t, reply);
                      setPanel(null);
                      refresh();
                      return null;
                    }}
                  />
                </>
              )}
            </>
          )}
        </div>

        <div className="factor-block">
          <h3 className="settings-subheading">{s.passkeysTitle}</h3>
          <p className="settings-lead">{s.passkeysLead}</p>
          {passkeys.length === 0 ? (
            <p className="settings-lead">{s.passkeysNone}</p>
          ) : (
            <ul className="factor-passkeys">
              {passkeys.map((item) => (
                <li key={item.id} className="factor-passkey">
                  <div className="factor-passkey-text">
                    <strong className="factor-passkey-name">{item.name}</strong>
                    <span className="factor-hint">
                      {s.passkeyAddedOn(date(item.createdAt))} · {item.lastUsedAt ? s.passkeyLastUsed(date(item.lastUsedAt)) : s.passkeyNeverUsed} · {item.backedUp ? s.passkeySynced : s.passkeyOneDevice}
                    </span>
                  </div>
                  <button type="button" className="btn btn-ghost btn-danger-quiet btn-sm" aria-label={s.passkeyRemoveLabel(item.name)} disabled={removing === item.id} onClick={() => remove(item)}>
                    {s.passkeyRemove}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {passkeys.length < MAX_PASSKEYS ? (
            <PasskeyAdd
              onAdded={(name) => {
                setNotice(s.passkeyAdded(name));
                refresh();
              }}
            />
          ) : (
            <p className="settings-lead">{s.passkeyTooMany(MAX_PASSKEYS)}</p>
          )}
        </div>
      </div>
    </section>
  );
}
