"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import type { DirectSignal } from "@/components/direct/DirectProvider";
import { useI18n } from "@/i18n/I18nProvider";
import type { E2eeClient } from "@/lib/e2ee/client";
import { pathTo } from "@/site/routes";

/**
 * What somebody who has asked to join a server reads once their encryption is set up: that it is done, that a yes from the server is what is
 * left, and the digits whoever lets them in will ask for. When the yes comes while the page is open it leads to the server.
 */
export default function JoinWait({ client, subscribe }: { client: Pick<E2eeClient, "people">; subscribe: (listener: (signal: DirectSignal) => void) => () => void }) {
  const { lang, t } = useI18n();
  const [identity, setIdentity] = useState<string | null>(null);
  const [letInto, setLetInto] = useState<string | null>(null);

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
  useEffect(() => subscribe((signal) => {
    if (signal.type === "e2ee.join.approved") setLetInto(signal.serverId);
  }), [subscribe]);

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
