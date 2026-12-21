"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { registerReverificationPrompt } from "@/lib/reverify-client";
import { post } from "@/lib/second-factor-client";
import CodeForm from "./CodeForm";
import { FactorDivider, FactorHead } from "./FactorCard";
import PasskeyVerify from "./PasskeyVerify";
import { factorMessage } from "./second-factor-errors";

/**
 * The prompt of the ten-minute rule, mounted once in the page frame. A destructive call that is answered with
 * `reverification_required` (src/lib/reverify-client.ts) opens it; the person enters a code or uses a passkey, and the
 * call is sent again. It is a native dialog, so the page behind it is inert, Escape closes it and focus comes back.
 */
export default function ReverificationHost({ totp, passkeys }: { totp: boolean; passkeys: number }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const settle = useRef<((ok: boolean) => void) | null>(null);
  const [open, setOpen] = useState(false);

  const close = useCallback((ok: boolean) => {
    const node = dialog.current;
    if (node?.open && typeof node.close === "function") node.close();
    setOpen(false);
    settle.current?.(ok);
    settle.current = null;
  }, []);

  useEffect(
    () =>
      registerReverificationPrompt(
        () =>
          new Promise<boolean>((resolve) => {
            settle.current?.(false);
            settle.current = resolve;
            setOpen(true);
          }),
      ),
    [],
  );

  useEffect(() => {
    const node = dialog.current;
    if (!node || !open || node.open) return;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    // showModal puts the focus on the first control, which is the link above the field: the code field is where the person types
    node.querySelector<HTMLElement>("input")?.focus();
  }, [open]);

  return (
    <dialog ref={dialog} className="factor-dialog" aria-labelledby="reverify-title" onCancel={(event) => { event.preventDefault(); close(false); }} onClose={() => open && close(false)}>
      {open && (
        <div className="factor-dialog-body">
          <FactorHead as="h2" id="reverify-title" title={t.secondFactor.reverifyTitle} lead={t.secondFactor.reverifyLead} />
          {totp && (
            <CodeForm
              autoFocus
              submitLabel={t.secondFactor.confirm}
              onSubmit={async (code) => {
                const reply = await post("/verify", { method: "code", code });
                if (!reply.ok) return factorMessage(t, reply);
                close(true);
                return null;
              }}
            />
          )}
          {totp && passkeys > 0 && <FactorDivider>{t.secondFactor.or}</FactorDivider>}
          {passkeys > 0 && <PasskeyVerify onVerified={() => close(true)} primary={!totp} />}
          <button type="button" className="btn btn-ghost sf-cancel" onClick={() => close(false)}>
            {t.secondFactor.reverifyCancel}
          </button>
        </div>
      )}
    </dialog>
  );
}
