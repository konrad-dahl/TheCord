"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Icon from "@/components/Icon";
import type { DirectSignal } from "@/components/direct/DirectProvider";
import { useI18n } from "@/i18n/I18nProvider";
import type { E2eeClient } from "@/lib/e2ee/client";
import { pathTo } from "@/site/routes";

/**
 * What somebody who has asked to join a server reads once their encryption is set up: that it is done, that a yes from the server is what is
 * left, and the digits whoever lets them in will ask for. When the yes comes it leads to the server. The yes is announced once, so the page is
 * read again when the stream comes back and when somebody returns to it; `letInto` is the server that has come since.
 */
export default function JoinWait({ client, subscribe, letInto: found = null }: { client: Pick<E2eeClient, "people">; subscribe: (listener: (signal: DirectSignal) => void) => () => void; letInto?: string | null }) {
  const { lang, t } = useI18n();
  const [identity, setIdentity] = useState<string | null>(null);
  const [told, setTold] = useState<string | null>(null);
  const letInto = told ?? found;
  const router = useRouter();

  useEffect(() => {
    let current = true;
    client.people.mine().then(
      (mine) => current && setIdentity(mine),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [client]);
  useEffect(() => {
    if (letInto) return;
    const back = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const stop = subscribe((signal) => {
      if (signal.type === "e2ee.join.approved") setTold(signal.serverId);
      else if (signal.type === "connected") router.refresh();
    });
    document.addEventListener("visibilitychange", back);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", back);
    };
  }, [subscribe, router, letInto]);

  return (
    <div className="chat-state" role="status">
      <span className="state-icon">
        <Icon name="check" size={22} />
      </span>
      <h3 className="state-title">{letInto ? t.invite.letInTitle : t.invite.readyTitle}</h3>
      {letInto ? (
        <Link href={pathTo(lang, "server", { id: letInto })} className="btn">
          {t.invite.letInOpen}
        </Link>
      ) : (
        <>
          <p className="state-text">{t.invite.readyText}</p>
          {identity && (
            <>
              <p className="state-text">{t.invite.readyDigits}</p>
              <p className="e2ee-digits" data-own-identity>
                <code>{identity}</code>
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}
