"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { enterReturn } from "@/lib/chat-origin";
import { post } from "@/lib/second-factor-client";
import CodeForm from "./CodeForm";
import PasskeyAdd from "./PasskeyAdd";
import PasskeyVerify from "./PasskeyVerify";
import SignOutButton from "./SignOutButton";
import TotpSetup from "./TotpSetup";
import { factorMessage } from "./second-factor-errors";

/**
 * What a signed-in person sees in place of the app until their session holds a proof of the second factor: the set-up
 * (an authenticator app or a passkey) for a person who has none, and the check for one who has. When it succeeds the
 * server renders the same address again, now with the proof, and the page they came for shows. When the address carries a way
 * back to /chat-enter (`enterReturn`: the person was sent here from the chat origin's way in), the person goes there instead, and
 * /chat-enter hands the chat origin a proof made from this one.
 */
export default function SecondFactorGate({
  step,
  totp,
  passkeys,
  impersonated = false,
}: {
  step: "enrol" | "verify";
  totp: boolean;
  passkeys: number;
  impersonated?: boolean;
}) {
  const router = useRouter();
  const { t } = useI18n();
  const [, startTransition] = useTransition();
  const done = () => {
    const back = enterReturn(window.location.search);
    if (back) window.location.assign(back);
    else startTransition(() => router.refresh());
  };

  if (impersonated) {
    return (
      <div className="page terms-gate factor-gate">
        <header className="page-header">
          <h1 className="page-title">{t.secondFactor.verifyTitle}</h1>
          <p className="page-lede">{t.secondFactor.verifyImpersonated}</p>
        </header>
        <SignOutButton />
      </div>
    );
  }

  if (step === "enrol") {
    return (
      <div className="page terms-gate factor-gate">
        <header className="page-header">
          <h1 className="page-title">{t.secondFactor.enrolTitle}</h1>
          <p className="page-lede">{t.secondFactor.enrolLead}</p>
        </header>
        <section className="factor-section" aria-labelledby="gate-totp">
          <h2 id="gate-totp" className="settings-heading">
            {t.secondFactor.totpTitle}
          </h2>
          <TotpSetup onDone={done} />
        </section>
        <section className="factor-section" aria-labelledby="gate-passkey">
          <h2 id="gate-passkey" className="settings-heading">
            {t.secondFactor.passkeysTitle}
          </h2>
          <p className="settings-lead">{t.secondFactor.passkeysLead}</p>
          <PasskeyAdd onAdded={done} />
        </section>
        <SignOutButton />
      </div>
    );
  }

  return (
    <div className="page terms-gate factor-gate">
      <header className="page-header">
        <h1 className="page-title">{t.secondFactor.verifyTitle}</h1>
        <p className="page-lede">{t.secondFactor.verifyLead}</p>
      </header>
      {totp && (
        <CodeForm
          autoFocus
          submitLabel={t.secondFactor.confirm}
          onSubmit={async (code) => {
            const reply = await post("/verify", { method: "code", code });
            if (!reply.ok) return factorMessage(t, reply);
            done();
            return null;
          }}
        />
      )}
      {totp && passkeys > 0 && <p className="factor-or">{t.secondFactor.or}</p>}
      {passkeys > 0 && <PasskeyVerify onVerified={done} />}
      <p className="factor-hint">{t.secondFactor.signedOutHint}</p>
      <SignOutButton />
    </div>
  );
}
