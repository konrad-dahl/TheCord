"use client";

import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Avatar from "@/components/Avatar";
import Icon from "@/components/Icon";
import { useDirect } from "@/components/direct/DirectProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { restoreInviteLink } from "@/lib/invite-return";
import { inviteCodeFrom } from "@/site/invite";
import { pathTo } from "@/site/routes";

type Card =
  | { state: "loading" }
  | { state: "error" }
  | { state: "invalid" }
  | { state: "banned"; serverName: string; reason: string }
  /** `identity`: the encryption is on and this person has theirs set up, so only an owner's or a moderator's yes is left. */
  | { state: "pending"; serverName: string; encrypted?: boolean; identity?: boolean }
  | { state: "ok"; serverId: string; serverName: string; memberCount: number; needsApproval: boolean };

/**
 * The shape of the fragment of a sealed link, `<token>.<key>` (the same as `parseInviteFragment` in src/lib/e2ee/invite.ts, which is
 * loaded only when a card has to be opened, so a page with the encryption off carries none of the encryption's code).
 */
const SEALED_LINK = /^([A-Za-z0-9_-]{6,64})\.([A-Za-z0-9_-]{43})$/;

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
 *
 * While the encryption is on a link is `#<token>.<key>`: only the token is sent. The server answers a sealed card (the server's name,
 * sealed in the browser of whoever made the link) and this page opens it with the key, which never leaves the browser. A link with no
 * key, or a card the key does not open, shows a neutral placeholder and never the server's id; the member count of a sealed card is
 * not known to anyone with only the link, so none is shown.
 */
export default function InviteRedeem() {
  const router = useRouter();
  const { lang, t, err } = useI18n();
  // null until the page is in the browser, where the fragment can be read
  const secret = useSyncExternalStore(
    subscribeToHash,
    () => {
      const fragment = window.location.hash.slice(1);
      return SEALED_LINK.test(fragment) ? fragment : (inviteCodeFrom(fragment) ?? "");
    },
    () => null,
  );
  // What the server is sent is the token; the key of a sealed card stays here
  const token = (secret ? SEALED_LINK.exec(secret)?.[1] : null) ?? secret;
  const [card, setCard] = useState<{ secret: string | null; value: Card }>({ secret: null, value: { state: "loading" } });
  // Counts up when the invite should be read again
  const [look, setLook] = useState(0);
  const [joining, setJoining] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Somebody who signed in on the way here comes back without the fragment, which waited in this tab
  useLayoutEffect(restoreInviteLink, []);

  useEffect(() => {
    if (secret === null || secret === "") return;
    let current = true;
    const token = SEALED_LINK.exec(secret)?.[1] ?? secret;
    void (async () => {
      let value: Card;
      try {
        const res = await fetch("/api/invites/preview", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) value = { state: "error" };
        else if (data.state === "member" && typeof data.serverId === "string") {
          router.replace(pathTo(lang, "server", { id: data.serverId }));
          return;
        } else if ((data.state === "ok" || data.state === "pending") && typeof data.encryptedPreview === "string") {
          // A sealed card: the name is in it, under the key of the link; without the key, or if it does not open, there is no name to show
          const opened = await (async () => {
            const { openInviteCard, parseInviteFragment } = await import("@/lib/e2ee/invite");
            const link = parseInviteFragment(secret);
            return link ? openInviteCard(link.key, data.encryptedPreview) : null;
          })().catch(() => null);
          const serverName = opened?.name ?? "";
          value =
            data.state === "pending"
              ? { state: "pending", serverName, encrypted: data.encrypted === true, identity: data.identity === true }
              : { state: "ok", serverId: data.serverId, serverName, memberCount: 0, needsApproval: data.needsApproval === true };
        } else if (data.state === "ok" || data.state === "pending" || data.state === "banned") value = data as Card;
        else value = { state: "invalid" };
      } catch {
        value = { state: "error" };
      }
      // A second look that fails changes nothing on the screen
      if (current && !(look > 0 && value.state === "error")) setCard({ secret, value });
    })();
    return () => {
      current = false;
    };
  }, [secret, lang, router, look]);

  // Whoever waits comes back here from setting up the encryption, and is let in while the page is open: it looks again then
  const waits = card.secret === secret && card.value.state === "pending";
  const { subscribe } = useDirect();
  useEffect(() => {
    if (!waits) return;
    const again = () => setLook((n) => n + 1);
    const back = () => {
      if (document.visibilityState === "visible") again();
    };
    const stop = subscribe((signal) => {
      if (signal.type === "e2ee.join.approved" || signal.type === "connected") again();
    });
    document.addEventListener("visibilitychange", back);
    window.addEventListener("pageshow", back);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("pageshow", back);
    };
  }, [waits, subscribe]);

  const join = async () => {
    if (!secret) return;
    setJoining(true);
    setProblem(null);
    try {
      const res = await fetch("/api/servers/join", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProblem(typeof data.error === "string" ? err(data.error) : t.invite.joinFailed);
        return;
      }
      if ((data.outcome === "joined" || data.outcome === "member") && typeof data.serverId === "string") {
        router.push(pathTo(lang, "server", { id: data.serverId }));
      } else if (data.outcome === "pending") {
        // A sealed server answers no name: the one the card was opened with is the name
        const known = card.secret === secret && card.value.state === "ok" ? card.value.serverName : "";
        setCard({ secret, value: { state: "pending", serverName: String(data.serverName || known), encrypted: data.encrypted === true, identity: data.identity === true } });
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

  // A name the server did not give and this page could not open is shown as a placeholder, never as the server's id
  const nameOf = (name: string) => name || t.sealedChannels.serverNameLocked;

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
          <p className="state-text">{t.moderation.bannedText(nameOf(shown.serverName))}</p>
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
            <Icon name={shown.identity ? "check" : "users"} size={24} />
          </span>
          <h1 className="state-title">{t.invite.pendingTitle}</h1>
          {/* They are let in by their identity (lib/e2ee/admission.ts), which a person in no server may not have set up. The setup is what
              the messages page opens with while there is none */}
          {shown.encrypted && !shown.identity ? (
            <>
              <p className="state-text">{t.invite.pendingSetUp(nameOf(shown.serverName))}</p>
              <Link href={pathTo(lang, "messages")} prefetch={false} className="btn">
                {t.invite.pendingSetUpButton}
              </Link>
            </>
          ) : (
            <>
              <p className="state-text">{shown.encrypted ? t.invite.pendingReady(nameOf(shown.serverName)) : t.invite.pendingText(nameOf(shown.serverName))}</p>
              {/* Nothing is left to press here, so the way out is the quiet button */}
              <Link href={pathTo(lang, "servers")} className="btn btn-secondary">
                {t.common.yourServers}
              </Link>
            </>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="state-page">
      <div className="state-card">
        {/* The server as whoever is in it sees it: its colour and its letter. Without the key there is no name, and so a lock */}
        <Avatar className="server-mark" tintId={shown.serverId} name={shown.serverName} locked={!shown.serverName} />
        <p className="state-text">{t.invite.cardLead}</p>
        <h1 className="state-title">{nameOf(shown.serverName)}</h1>
        {/* Every server has its owner, so none means that the server did not say: it does not for a sealed name */}
        {shown.memberCount > 0 && <p className="state-text">{t.servers.members(shown.memberCount)}</p>}
        <p className="state-text">{shown.needsApproval ? t.invite.needsApprovalText : t.invite.cardText}</p>
        <p className="state-text">{t.invite.operator}</p>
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
