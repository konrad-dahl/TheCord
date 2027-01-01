"use client";

import { useEffect, useId, useState } from "react";
import CopyInviteButton from "@/components/CopyInviteButton";
import Icon from "@/components/Icon";
import LocalTime from "@/components/LocalTime";
import { useServerName } from "@/components/chat/SealedNames";
import { useE2ee } from "@/components/e2ee/E2eeProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchWithReverification } from "@/lib/reverify-client";
import { inviteLink } from "@/site/invite";

/** What the route answers for a new link, and what the list of servers keeps of one. */
export interface InviteState {
  inviteCode: string | null;
  inviteExpiresAt: string | null;
  inviteMaxUses: number | null;
  inviteUses: number;
  /** The sealed card of the link, when it has one. */
  invitePreview?: string;
}

interface InviteControlsProps {
  serverId: string;
  /** The secret of the link that works now; null when none does (it expired, was used up or was never made). */
  inviteCode: string | null;
  expiresAt?: string | null;
  maxUses?: number | null;
  uses?: number;
  /** The sealed card of the link, when it has one. */
  preview?: string;
  /** The server's sealed name (a server on end-to-end encryption): its links carry a card with the name, under a key in the link. */
  nameSealed?: string | null;
  /** The server is on end-to-end encryption: with no `nameSealed` its name is about to be sealed, on the owner's device. */
  encrypted?: boolean;
  /** This page is the one that seals the name (the owner has the server open), so the link is worth waiting for: see SEALING_WAIT. */
  sealing?: boolean;
  /** Called with the new link once the server has replaced it, so a list that holds the link can keep it. */
  onChange?: (state: InviteState) => void;
  disabled?: boolean;
}

const EXPIRIES = ["1h", "1d", "7d", "30d"] as const;
type Expiry = (typeof EXPIRIES)[number];

/** How long the copy button of a new server waits for the name to be sealed. After that the link is given as it is, with the line that says what it lacks. */
const SEALING_WAIT = 10_000;

/**
 * The copy button of an owner or a moderator, what the link allows (until when, how many have used it), and a New link
 * button. New link opens a short form first (how long it works, how many people it admits: a week and no limit when left
 * alone), says that a link that works now stops working, then POSTs /api/servers/[id]/invite/regenerate; the copy button copies the new
 * link from then on. The link's secret is in its fragment, so the address a person shares never carries it in a path.
 *
 * On a server whose name is sealed the link is `#<token>.<key>`: the key opens the card the guest reads the name from. The key is kept
 * nowhere: this device works it out from the card (`client.names.inviteKey`). A link that has no card yet (the one a server is made
 * with is older than its sealed name) gets one here. A device that cannot open the name shares the link without a key, and the guest
 * reads a placeholder. A card is never replaced, so a link made before the server was renamed, or before this device had the name key
 * of the time, is copied without a key too, and a line under it says that a new link shows the name.
 */
export default function InviteControls({ serverId, inviteCode, expiresAt = null, maxUses = null, uses = 0, preview, nameSealed = null, encrypted = false, sealing = false, onChange, disabled }: InviteControlsProps) {
  const { lang, t, err } = useI18n();
  const [state, setState] = useState<InviteState>({ inviteCode, inviteExpiresAt: expiresAt, inviteMaxUses: maxUses, inviteUses: uses, invitePreview: preview });
  const [confirming, setConfirming] = useState(false);
  const [expiry, setExpiry] = useState<Expiry>("7d");
  const [limit, setLimit] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const ids = useId();

  // A link that came down from the page (a refresh) wins over the one held here
  const [seen, setSeen] = useState(inviteCode);
  if (seen !== inviteCode) {
    setSeen(inviteCode);
    setState({ inviteCode, inviteExpiresAt: expiresAt, inviteMaxUses: maxUses, inviteUses: uses, invitePreview: preview });
  }

  const phase = useE2ee();
  const names = nameSealed && phase?.kind === "open" ? phase.client.names : null;
  // Changes once the name key has reached a device that was open before it
  const { locked } = useServerName("", true);
  // What this device made of the link, by its token, and nothing while it is at work. `named` with no key: a new link would show the name, this one does not
  const [linkKey, setLinkKey] = useState<{ code: string; key: string | null; named: boolean } | null>(null);
  const { inviteCode: code, invitePreview: card } = state;
  useEffect(() => {
    if (!names || !nameSealed || !code) return;
    let live = true;
    void (async () => {
      if (card) return names.inviteKey(serverId, card, nameSealed);
      const made = await names.inviteCard(serverId, nameSealed);
      if (!made) return { key: null, named: false };
      const res = await fetch(`/api/servers/${serverId}/invite/card`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteCode: code, preview: made.preview }),
      });
      // Another device may have been first: the card that is kept is the one that counts
      const kept = res.ok ? (await res.json()).invitePreview : null;
      if (kept === made.preview) return { key: made.key, named: true };
      return typeof kept === "string" ? names.inviteKey(serverId, kept, nameSealed) : { key: null, named: true };
    })()
      .catch(() => null)
      .then((found) => {
        // A try that broke off takes nothing away from what an earlier one found
        if (live) setLinkKey((held) => (found ? { code, ...found } : held?.code === code ? held : { code, key: null, named: false }));
      });
    return () => {
      live = false;
    };
  }, [names, nameSealed, serverId, code, card, locked]);

  const found = linkKey?.code === code ? linkKey : null;
  const secret = code && found?.key ? `${code}.${found.key}` : code;
  // A link that will not show the guest the server's name says so where it is copied
  const beforeName = encrypted && !nameSealed;
  const [waited, setWaited] = useState(false);
  const waitsForName = beforeName && sealing && !waited;
  useEffect(() => {
    if (!waitsForName) return;
    const timer = setTimeout(() => setWaited(true), SEALING_WAIT);
    return () => clearTimeout(timer);
  }, [waitsForName]);
  const nameless = waitsForName ? null : beforeName ? t.servers.inviteBeforeName : nameSealed && found?.named && !found.key ? t.servers.inviteNoName : null;
  // The link is not handed out half made: the button waits for the device, and only for as long as it is at work
  const making = waitsForName || (!!nameSealed && !!code && (phase?.kind === "starting" || (!!names && linkKey?.code !== code)));

  const limitNumber = limit.trim() === "" ? null : Number(limit);
  const limitValid = limitNumber === null || (Number.isInteger(limitNumber) && limitNumber >= 1 && limitNumber <= 1000);

  const failed = state.inviteCode ? t.servers.newLinkFailed : t.servers.firstLinkFailed;

  const replace = async () => {
    if (!limitValid) return;
    setPending(true);
    setError(null);
    try {
      const made = names && nameSealed ? await names.inviteCard(serverId, nameSealed).catch(() => null) : null;
      const res = await fetchWithReverification(`/api/servers/${serverId}/invite/regenerate`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expiresIn: expiry, maxUses: limitNumber, ...(made && { preview: made.preview }) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.inviteCode !== "string") {
        setError(typeof data.error === "string" ? err(data.error) : failed);
        return;
      }
      // `seen` keeps the last link the page handed down, so a page that does not pass the new one back (the side
      // panel) does not undo the replacement on the next render
      const next: InviteState = {
        inviteCode: data.inviteCode,
        inviteExpiresAt: typeof data.inviteExpiresAt === "string" ? data.inviteExpiresAt : null,
        inviteMaxUses: typeof data.inviteMaxUses === "number" ? data.inviteMaxUses : null,
        inviteUses: typeof data.inviteUses === "number" ? data.inviteUses : 0,
        ...(typeof data.invitePreview === "string" && { invitePreview: data.invitePreview }),
      };
      if (made) setLinkKey({ code: data.inviteCode, key: made.key, named: true });
      setState(next);
      setConfirming(false);
      setDone(true);
      onChange?.(next);
    } catch {
      setError(failed);
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      {secret ? (
        <>
          <CopyInviteButton inviteCode={secret} disabled={disabled || pending || making} />
          <p className="invite-terms">
            {state.inviteExpiresAt && (
              <>
                {t.servers.inviteUntil("")}
                <LocalTime iso={state.inviteExpiresAt} />
                {" · "}
              </>
            )}
            <span className="invite-used">{t.servers.inviteUsed(state.inviteUses, state.inviteMaxUses)}</span>
          </p>
          {nameless && <p className="invite-terms">{nameless}</p>}
        </>
      ) : (
        <p className="invite-terms">{t.servers.inviteNone}</p>
      )}
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => {
          setConfirming(true);
          setDone(false);
          setError(null);
        }}
        disabled={disabled || pending || confirming}
        aria-expanded={confirming}
      >
        <Icon name="link" />
        {t.servers.newLink}
      </button>
      {confirming && (
        <div className="invite-confirm" role="group" aria-label={t.servers.newLink}>
          <div className="invite-options">
            <label htmlFor={`${ids}-expiry`}>{t.servers.newLinkExpiry}</label>
            <select id={`${ids}-expiry`} value={expiry} onChange={(event) => setExpiry(event.target.value as Expiry)} disabled={pending}>
              {EXPIRIES.map((key) => (
                <option key={key} value={key}>
                  {t.servers[`expiry${key}` as "expiry1h" | "expiry1d" | "expiry7d" | "expiry30d"]}
                </option>
              ))}
            </select>
            <label htmlFor={`${ids}-limit`}>{t.servers.newLinkMaxUses}</label>
            <input
              id={`${ids}-limit`}
              type="number"
              inputMode="numeric"
              min={1}
              max={1000}
              step={1}
              value={limit}
              placeholder={t.servers.newLinkMaxUsesPlaceholder}
              onChange={(event) => setLimit(event.target.value)}
              aria-invalid={limitValid ? undefined : true}
              disabled={pending}
            />
            <span>{t.servers.newLinkMaxUsesUnit}</span>
          </div>
          {/* The warning is for a link that works now; with none there is nothing to replace */}
          {state.inviteCode && <p className="invite-confirm-text">{t.servers.newLinkConfirm}</p>}
          <div className="invite-confirm-actions">
            {state.inviteCode ? (
              <button type="button" className="btn btn-danger btn-sm" onClick={() => void replace()} disabled={pending || !limitValid}>
                {pending ? t.servers.newLinkWorking : t.servers.newLinkYes}
              </button>
            ) : (
              <button type="button" className="btn btn-sm" onClick={() => void replace()} disabled={pending || !limitValid}>
                {pending ? t.servers.firstLinkWorking : t.servers.firstLinkYes}
              </button>
            )}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(false)} disabled={pending}>
              {t.servers.newLinkNo}
            </button>
          </div>
        </div>
      )}
      {done && secret && (
        <p className="invite-done" role="status">
          {t.servers.newLinkDone} <code className="invite-done-link">{inviteLink(window.location.origin, lang, secret)}</code>
        </p>
      )}
      {error && (
        <p className="inline-error invite-confirm-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
