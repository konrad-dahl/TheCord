"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { inviteCodeFrom } from "@/site/invite";
import { pathTo } from "@/site/routes";

type Card =
  | { state: "loading" }
  | { state: "error" }
  | { state: "invalid" }
  | { state: "banned"; serverName: string; reason: string }
  | { state: "pending"; serverName: string }
  | { state: "ok"; serverId: string; serverName: string; memberCount: number; needsApproval: boolean };

const subscribeToHash = (onChange: () => void) => {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
};

/**
 * The invite page for a signed-in person. The invite's secret is in the fragment of the address (/invite#<secret>): a browser
 * keeps the fragment to itself, so no server and no access log ever sees it. It is read here and sent in the body of a POST,
 * first to read what it leads to (nothing is written: loading the page joins nobody, and a link preview or a prefetch cannot read
 * a fragment anyway) and then, when the person presses the button, to join. An invite that does not work for any reason (unknown,
 * expired, used up, replaced) reads as the one invalid card.
 */
export default function InviteRedeem() {
  const router = useRouter();
  const { lang, t, err } = useI18n();
  // null until the page is in the browser, where the fragment can be read
  const secret = useSyncExternalStore(
    subscribeToHash,
    () => inviteCodeFrom(window.location.hash.slice(1)) ?? "",
    () => null,
  );
  const [card, setCard] = useState<{ secret: string | null; value: Card }>({ secret: null, value: { state: "loading" } });
  const [joining, setJoining] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (secret === null || secret === "") return;
    let current = true;
    void (async () => {
      let value: Card;
      try {
        const res = await fetch("/api/invites/preview", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: secret }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) value = { state: "error" };
        else if (data.state === "member" && typeof data.serverId === "string") {
          router.replace(pathTo(lang, "server", { id: data.serverId }));
          return;
        } else if (data.state === "ok" || data.state === "pending" || data.state === "banned") value = data as Card;
        else value = { state: "invalid" };
      } catch {
        value = { state: "error" };
      }
      if (current) setCard({ secret, value });
    })();
    return () => {
      current = false;
    };
  }, [secret, lang, router]);

  const join = async () => {
    if (!secret) return;
    setJoining(true);
    setProblem(null);
    try {
      const res = await fetch("/api/servers/join", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: secret }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProblem(typeof data.error === "string" ? err(data.error) : t.invite.joinFailed);
        return;
      }
      if ((data.outcome === "joined" || data.outcome === "member") && typeof data.serverId === "string") {
        router.push(pathTo(lang, "server", { id: data.serverId }));
      } else if (data.outcome === "pending") {
        setCard({ secret, value: { state: "pending", serverName: String(data.serverName ?? "") } });
      } else if (data.outcome === "banned") {
        setCard({ secret, value: { state: "banned", serverName: String(data.serverName ?? ""), reason: String(data.reason ?? "") } });
      } else {
        setCard({ secret, value: { state: "invalid" } });
      }
    } catch {
      setProblem(t.invite.joinFailed);
    } finally {
      setJoining(false);
    }
  };

  // What the card shows: nothing to read yet (server render, or the fragment is not read), no secret in the address, or the answer for this secret
  const shown: Card = secret === null ? { state: "loading" } : secret === "" ? { state: "invalid" } : card.secret === secret ? card.value : { state: "loading" };

  const home = (
    <Link href={pathTo(lang, "servers")} className="btn">
      {t.common.yourServers}
    </Link>
  );

  if (shown.state === "loading") {
    return (
      <div className="state-page">
        <div className="state-card" role="status">
          <p className="state-text">{t.invite.reading}</p>
        </div>
      </div>
    );
  }
  if (shown.state === "error") {
    return (
      <div className="state-page">
        <div className="state-card" role="alert">
          <p className="state-text">{t.invite.failed}</p>
          {home}
        </div>
      </div>
    );
  }
  if (shown.state === "invalid") {
    return (
      <div className="state-page">
        <div className="state-card">
          <span className="state-icon">
            <Icon name="ban" size={24} />
          </span>
          <h1 className="state-title">{t.invite.badTitle}</h1>
          <p className="state-text">{t.invite.badText}</p>
          {home}
        </div>
      </div>
    );
  }
  if (shown.state === "banned") {
    // The same words as the server's own page tells a banned person (BannedNotice)
    return (
      <div className="state-page">
        <div className="state-card">
          <span className="state-icon">
            <Icon name="ban" size={24} />
          </span>
          <h1 className="state-title">{t.moderation.bannedTitle}</h1>
          <p className="state-text">{t.moderation.bannedText(shown.serverName)}</p>
          <p className="state-text">
            <strong>{t.moderation.bannedReason}:</strong> {shown.reason}
          </p>
          {home}
        </div>
      </div>
    );
  }
  if (shown.state === "pending") {
    return (
      <div className="state-page">
        <div className="state-card" role="status">
          <span className="state-icon">
            <Icon name="users" size={24} />
          </span>
          <h1 className="state-title">{t.invite.pendingTitle}</h1>
          <p className="state-text">{t.invite.pendingText(shown.serverName)}</p>
          {home}
        </div>
      </div>
    );
  }
  return (
    <div className="state-page">
      <div className="state-card">
        <span className="state-icon">
          <Icon name="users" size={24} />
        </span>
        <p className="state-text">{t.invite.cardLead}</p>
        <h1 className="state-title">{shown.serverName}</h1>
        <p className="state-text">{t.servers.members(shown.memberCount)}</p>
        <p className="state-text">{shown.needsApproval ? t.invite.needsApprovalText : t.invite.cardText}</p>
        <button type="button" className="btn" onClick={() => void join()} disabled={joining}>
          {t.invite.join}
        </button>
        {problem && (
          <p className="inline-error" role="alert">
            {problem}
          </p>
        )}
      </div>
    </div>
  );
}
