"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { ReadableRefusedError } from "@/lib/encrypted-only";
import type { PublicMessage, PublicUser } from "@/lib/public-user";
import type { RealtimeChannel } from "@/lib/realtime/bus";
import { MIN_QUERY_LENGTH, type SnippetPart } from "@/lib/search";
import { messageAuthor } from "@/lib/message-author";
import { useBlocks } from "@/components/safety/BlocksProvider";

/** What the person has typed and chosen. The workspace holds it so the box and the panel share it. */
export interface SearchState {
  q: string;
  /** A user id, or "" for anyone. */
  from: string;
  /** A channel id, or "" for every channel. */
  channel: string;
  /** Dates as the date fields hold them: YYYY-MM-DD, or "". */
  after: string;
  before: string;
  open: boolean;
}

export const emptySearch: SearchState = { q: "", from: "", channel: "", after: "", before: "", open: false };

/** One hit as GET /api/servers/[id]/search answers it. */
export interface SearchHit {
  message: Omit<PublicMessage, "sentAt" | "createdAt"> & { sentAt: string; createdAt: string };
  channel: { id: string; name: string };
  snippet: SnippetPart[];
}

/** Whether the typed query is long enough for the server to search. */
export const isSearchable = (state: SearchState) => state.q.trim().length >= MIN_QUERY_LENGTH;

/** How long typing has to pause before a search is sent. A pause in typing, never a timer that checks anything. */
const TYPING_PAUSE_MS = 180;

/** The start of a day in the viewer's own zone, as the instant the server compares against. */
function startOfDay(date: string, plusDays = 0): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d + plusDays).toISOString();
}

/** The request for one page of hits. `to` is inclusive for the person, so the server's `before` is the start of the next day. */
function searchUrl(serverId: string, state: SearchState, cursor: string | null): string {
  const params = new URLSearchParams({ q: state.q.trim() });
  if (state.from) params.set("from", state.from);
  if (state.channel) params.set("channel", state.channel);
  if (state.after) params.set("after", startOfDay(state.after));
  if (state.before) params.set("before", startOfDay(state.before, 1));
  if (cursor) params.set("cursor", cursor);
  return `/api/servers/${serverId}/search?${params}`;
}

interface BoxProps {
  value: string;
  open: boolean;
  panelId: string;
  inputRef: RefObject<HTMLInputElement | null>;
  onChange: (q: string) => void;
  onClose: () => void;
  onFirstHit: () => void;
}

/**
 * The search field in the channel column's header. Ctrl + K and / focus it (the workspace listens for them). Focusing it
 * opens nothing: the results take the chat's place once the query is long enough to search (the workspace opens the
 * panel from `onChange`).
 */
export function SearchBox({ value, open, panelId, inputRef, onChange, onClose, onFirstHit }: BoxProps) {
  const { t } = useI18n();

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (open) onClose();
      else if (value) onChange("");
      else event.currentTarget.blur();
    } else if (event.key === "ArrowDown" && open) {
      event.preventDefault();
      onFirstHit();
    }
  };

  return (
    <div className={`search-box${open ? " is-open" : ""}`} role="search">
      <span className="search-box-icon" aria-hidden="true">
        <Icon name="search" size={14} />
      </span>
      <input
        ref={inputRef}
        type="search"
        className="search-input"
        value={value}
        placeholder={t.search.placeholder}
        aria-label={t.search.label}
        aria-keyshortcuts="Control+K /"
        aria-controls={open ? panelId : undefined}
        autoComplete="off"
        spellCheck={false}
        maxLength={200}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {value ? (
        <button
          type="button"
          className="search-box-clear"
          aria-label={t.search.clear}
          title={t.search.clear}
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
        >
          <Icon name="x" size={14} />
        </button>
      ) : (
        <kbd className="search-box-hint" title={t.search.shortcutLabel} aria-hidden="true">
          {t.search.shortcut}
        </kbd>
      )}
    </div>
  );
}

interface PanelProps {
  id: string;
  serverId: string;
  state: SearchState;
  members: PublicUser[];
  channels: RealtimeChannel[];
  inputRef: RefObject<HTMLInputElement | null>;
  onChange: (next: Partial<SearchState>) => void;
  onClose: () => void;
  onPick: (hit: SearchHit) => void;
  /** Where the hits come from when it is not the server's search route: an encrypted server searches the messages the device has opened. */
  source?: (state: SearchState, cursor: string | null) => Promise<{ results: SearchHit[]; nextCursor: string | null }>;
  /** A line under the status that says where the search runs (shown with `source`). */
  note?: string;
  /**
   * The ids of the channels whose name matches the query, found on the device from the names it opened (an encrypted server's channel
   * names are sealed, so the server cannot search them). Shown above the message hits; `onPickChannel` opens one.
   */
  nameSource?: (query: string) => Promise<string[]>;
  onPickChannel?: (channelId: string) => void;
}

interface Answer {
  /** The request this answer belongs to. */
  key: string;
  hits: SearchHit[];
  next: string | null;
  failed: boolean;
  /** The channels whose name matches (with `nameSource`). */
  named: string[];
}

/**
 * The results, over the chat. Each change of the query or a filter sends one request (after a short pause in typing)
 * and drops the one before it; the answer is shown when it belongs to what is typed now, so a late answer for an
 * earlier query never replaces a newer one. 25 hits come at a time, with "Show more" for the next page.
 */
export function SearchPanel({ id, serverId, state, members, channels, inputRef, onChange, onClose, onPick, source, note, nameSource, onPickChannel }: PanelProps) {
  const { t } = useI18n();
  const { blocked } = useBlocks();
  const listRef = useRef<HTMLUListElement>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const searchable = isSearchable(state);
  const key = searchable ? `${attempt}|${searchUrl(serverId, state, null)}` : null;

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        let data: { results?: SearchHit[]; nextCursor?: string | null };
        if (source) {
          data = await source(state, null);
        } else if (process.env.THECORD_ENCRYPTED_ONLY === "1") {
          throw new ReadableRefusedError();
        } else {
          const res = await fetch(searchUrl(serverId, state, null), { credentials: "include", signal: controller.signal });
          if (!res.ok) throw new Error(String(res.status));
          data = await res.json();
        }
        // The names of the channels are a second search over what the device opened; it never fails the message search
        const named = nameSource ? await nameSource(state.q.trim()).catch(() => []) : [];
        if (controller.signal.aborted) return;
        setAnswer({ key, hits: data.results ?? [], next: data.nextCursor ?? null, failed: false, named });
      } catch (error) {
        if ((error as Error).name === "AbortError") return;
        setAnswer({ key, hits: [], next: null, failed: true, named: [] });
      }
    }, TYPING_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // The request is made from the same fields the key is made from
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, serverId]);

  const current = answer && answer.key === key ? answer : null;
  // The channels whose name matched, drawn with the names the page holds (the opened ones)
  const namedChannels = current ? current.named.map((id) => channels.find((c) => c.id === id)).filter((c): c is RealtimeChannel => c !== undefined) : [];
  const loading = searchable && !current;

  const showMore = async () => {
    if (!current?.next || loadingMore) return;
    setLoadingMore(true);
    try {
      let data: { results?: SearchHit[]; nextCursor?: string | null };
      if (source) {
        data = await source(state, current.next);
      } else if (process.env.THECORD_ENCRYPTED_ONLY === "1") {
        throw new ReadableRefusedError();
      } else {
        const res = await fetch(searchUrl(serverId, state, current.next), { credentials: "include" });
        if (!res.ok) throw new Error(String(res.status));
        data = await res.json();
      }
      setAnswer((prev) =>
        prev && prev.key === current.key
          ? {
              ...prev,
              hits: [...prev.hits, ...(data.results ?? []).filter((h) => !prev.hits.some((p) => p.message.id === h.message.id))],
              next: data.nextCursor ?? null,
            }
          : prev,
      );
    } catch {
      setAnswer((prev) => (prev && prev.key === current.key ? { ...prev, failed: true } : prev));
    } finally {
      setLoadingMore(false);
    }
  };

  const hasFilter = Boolean(state.from || state.channel || state.after || state.before);

  const onListKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      inputRef.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const target = event.target as HTMLElement;
    if (!target.matches("[data-search-hit]")) return;
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-search-hit]") ?? [])];
    const at = items.indexOf(target);
    event.preventDefault();
    if (event.key === "ArrowDown") items[at + 1]?.focus();
    else if (at === 0) inputRef.current?.focus();
    else items[at - 1]?.focus();
  };

  const time = (iso: string) =>
    new Date(iso).toLocaleString(t.dateLocale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

  return (
    <section id={id} className="search-panel" aria-label={t.search.panelLabel} onKeyDown={onListKeyDown}>
      <div className="search-panel-bar">
        <div className="search-filters" role="group" aria-label={t.search.filters}>
          <label className="search-filter">
            <span>{t.search.author}</span>
            <select className="input-sm" value={state.from} onChange={(e) => onChange({ from: e.target.value })}>
              <option value="">{t.search.anyAuthor}</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label className="search-filter">
            <span>{t.search.channel}</span>
            <select className="input-sm" value={state.channel} onChange={(e) => onChange({ channel: e.target.value })}>
              <option value="">{t.search.anyChannel}</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  # {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="search-filter">
            <span>{t.search.after}</span>
            <input type="date" className="input-sm" value={state.after} max={state.before || undefined} onChange={(e) => onChange({ after: e.target.value })} />
          </label>
          <label className="search-filter">
            <span>{t.search.before}</span>
            <input type="date" className="input-sm" value={state.before} min={state.after || undefined} onChange={(e) => onChange({ before: e.target.value })} />
          </label>
        </div>
        <div className="search-panel-actions">
          {hasFilter && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange({ from: "", channel: "", after: "", before: "" })}>
              {t.search.clearFilters}
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-icon" aria-label={t.search.close} title={t.search.close} onClick={() => {
            onClose();
            inputRef.current?.focus();
          }}>
            <Icon name="x" size={16} />
          </button>
        </div>
      </div>

      <div className="search-results" aria-busy={loading}>
        <p className="search-status" role="status" aria-live="polite">
          {!searchable
            ? t.search.minChars
            : loading
              ? t.search.searching
              : current?.failed && current.hits.length === 0
                ? ""
                : current && current.hits.length > 0
                  ? t.search.count(current.hits.length, current.next !== null)
                  : namedChannels.length > 0
                    ? ""
                    : t.search.none}
        </p>

        {searchable && current && !current.failed && current.hits.length === 0 && namedChannels.length === 0 && <p className="search-hint">{t.search.noneHint}</p>}
        {namedChannels.length > 0 && (
          <>
            <p className="search-hint" data-search-channels-title>
              {t.sealedChannels.channelMatches}
            </p>
            <ul className="search-hit-list" data-search-channels>
              {namedChannels.map((channel) => (
                <li key={channel.id}>
                  <button type="button" className="search-hit" data-search-hit data-search-channel={channel.id} onClick={() => onPickChannel?.(channel.id)}>
                    <span className="search-hit-meta">
                      <span className="search-hit-channel">
                        <span className="channel-hash" aria-hidden="true">
                          #
                        </span>
                        {channel.name}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {source && note && (
          <p className="search-hint" data-search-note>
            {note}
          </p>
        )}

        {current?.failed && (
          <div className="search-error" role="alert">
            <span>{t.search.failed}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                if (current.hits.length === 0) setAttempt((n) => n + 1);
                else setAnswer({ ...current, failed: false });
              }}
            >
              {t.search.retry}
            </button>
          </div>
        )}

        {current && current.hits.length > 0 && (
          <ul ref={listRef} className="search-hit-list">
            {current.hits.map((hit) => {
              // A hit by a person the viewer has blocked says so instead of showing the text it matched; the server marked it
              // when it answered, and a block made since is in the viewer's own list
              const author = messageAuthor(hit.message);
              const hidden = hit.message.authorBlocked === true || (author !== null && blocked.has(author.id));
              return (
                <li key={hit.message.id}>
                  <button type="button" className="search-hit" data-search-hit onClick={() => onPick(hit)}>
                    <span className="search-hit-meta">
                      <span className="search-hit-channel">
                        <span className="channel-hash" aria-hidden="true">
                          #
                        </span>
                        {hit.channel.name}
                      </span>
                      <span className={`search-hit-author${author ? "" : " is-gone"}`}>{author?.name ?? t.chat.deletedUser}</span>
                      <time className="search-hit-time" dateTime={hit.message.sentAt}>
                        {time(hit.message.sentAt)}
                      </time>
                    </span>
                    {hidden ? (
                      <span className="search-hit-snippet is-blocked">{t.safety.blockedMessage}</span>
                    ) : (
                      <span className="search-hit-snippet">
                        {hit.snippet.map((part, i) => (part.match ? <mark key={i}>{part.text}</mark> : part.text))}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {current && current.next && !current.failed && (
          <button type="button" className="btn btn-ghost search-more" disabled={loadingMore} onClick={() => void showMore()}>
            {loadingMore ? t.search.loadingMore : t.search.loadMore}
          </button>
        )}
      </div>
    </section>
  );
}

/** A stable id for the panel, so the box can point at it. */
export function useSearchPanelId(): string {
  return `search-${useId().replace(/:/g, "")}`;
}
