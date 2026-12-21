"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { enterReturn } from "@/lib/chat-origin";
import { post } from "@/lib/second-factor-client";
import CodeForm from "./CodeForm";
import { FactorDivider, FactorHead } from "./FactorCard";
import PasskeyAdd from "./PasskeyAdd";
import PasskeyVerify from "./PasskeyVerify";
import SignOutButton from "./SignOutButton";
import TotpSetup from "./TotpSetup";
import { factorMessage } from "./second-factor-errors";

/** The centred card every screen of the gate sits in. `wide` is the set-up, which has two columns for a moment. */
function GateCard({ wide = false, children }: { wide?: boolean; children: ReactNode }) {
  return (
    <div className="page sf-page">
      <div className={wide ? "sf-card sf-card-wide" : "sf-card"}>{children}</div>
    </div>
  );
}

function GateFoot({ hint = true }: { hint?: boolean }) {
  const { t } = useI18n();
  return (
    <footer className="sf-foot">
      {hint && <span>{t.secondFactor.signedOutHint}</span>}
      <SignOutButton />
    </footer>
  );
}

type Method = "totp" | "passkey";
const METHODS: Method[] = ["totp", "passkey"];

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
  const s = t.secondFactor;
  const [, startTransition] = useTransition();
  const [method, setMethod] = useState<Method>("totp");
  const [secretMade, setSecretMade] = useState(false);
  const tabs = useRef<Record<Method, HTMLButtonElement | null>>({ totp: null, passkey: null });
  const done = () => {
    const back = enterReturn(window.location.search);
    if (back) window.location.assign(back);
    else startTransition(() => router.refresh());
  };

  if (impersonated) {
    return (
      <GateCard>
        <FactorHead title={s.verifyTitle} lead={s.verifyImpersonated} />
        <GateFoot hint={false} />
      </GateCard>
    );
  }

  if (step === "enrol") {
    const pick = (next: Method) => {
      setMethod(next);
      tabs.current[next]?.focus();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const at = METHODS.indexOf(method);
      if (event.key === "ArrowRight" || event.key === "ArrowDown") pick(METHODS[(at + 1) % METHODS.length]);
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") pick(METHODS[(at + METHODS.length - 1) % METHODS.length]);
      else if (event.key === "Home") pick(METHODS[0]);
      else if (event.key === "End") pick(METHODS[METHODS.length - 1]);
      else return;
      event.preventDefault();
    };
    return (
      <GateCard wide>
        <FactorHead title={s.enrolTitle} lead={s.enrolLead} />
        {!secretMade && (
          <div className="sf-tabs" role="tablist" aria-label={s.enrolMethods} onKeyDown={onKeyDown}>
            {METHODS.map((id) => (
              <button
                key={id}
                ref={(node) => {
                  tabs.current[id] = node;
                }}
                type="button"
                role="tab"
                id={`gate-tab-${id}`}
                className="sf-tab"
                aria-selected={method === id}
                aria-controls={`gate-panel-${id}`}
                tabIndex={method === id ? 0 : -1}
                onClick={() => setMethod(id)}
              >
                {id === "totp" ? s.totpTitle : s.passkeysTitle}
              </button>
            ))}
          </div>
        )}
        <div role="tabpanel" id="gate-panel-totp" aria-labelledby="gate-tab-totp" hidden={method !== "totp"}>
          <TotpSetup onDone={done} onStarted={() => setSecretMade(true)} />
        </div>
        <div role="tabpanel" id="gate-panel-passkey" aria-labelledby="gate-tab-passkey" hidden={method !== "passkey" || secretMade}>
          <div className="sf-stack">
            <p className="sf-lead">{s.passkeysLead}</p>
            <PasskeyAdd onAdded={done} />
          </div>
        </div>
        <GateFoot />
      </GateCard>
    );
  }

  return (
    <GateCard>
      <FactorHead title={s.verifyTitle} lead={totp ? s.verifyLeadCode : s.verifyLeadPasskey} />
      {totp && (
        <CodeForm
          autoFocus
          submitLabel={s.confirm}
          onSubmit={async (code) => {
            const reply = await post("/verify", { method: "code", code });
            if (!reply.ok) return factorMessage(t, reply);
            done();
            return null;
          }}
        />
      )}
      {totp && passkeys > 0 && <FactorDivider>{s.or}</FactorDivider>}
      {passkeys > 0 && <PasskeyVerify onVerified={done} primary={!totp} />}
      <GateFoot />
    </GateCard>
  );
}
