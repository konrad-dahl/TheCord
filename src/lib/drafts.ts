/**
 * Drafts: what a person was typing in a channel or a conversation, kept in the browser under `drafts` (see
 * src/site/storage.ts). One JSON object maps a scope (`<userId>:ch:<channelId>` or `<userId>:dm:<conversationId>`) to
 * the text, so two people who sign in on one browser never see each other's unsent text. The functions here are pure;
 * src/components/chat/draftStore.ts reads and writes the browser's storage with them.
 */

/** The most drafts kept at once; when a new one would make more, the one written longest ago goes. */
export const MAX_DRAFTS = 50;

/** The longest draft kept, the same as the longest message (the box has `maxLength` 2000). */
export const MAX_DRAFT_LENGTH = 2000;

export type Drafts = Record<string, string>;

export function draftScope(userId: string, channelId: string, direct: boolean): string {
  return `${userId}:${direct ? "dm" : "ch"}:${channelId}`;
}

/** The stored text as drafts. Nothing stored, damaged text or a value of another shape reads as no drafts. */
export function parseDrafts(raw: string | null): Drafts {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Drafts = {};
    for (const [scope, text] of Object.entries(parsed)) {
      if (typeof text === "string" && text.length > 0) out[scope] = text.slice(0, MAX_DRAFT_LENGTH);
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * The drafts with one scope set to `text`. A text that is only whitespace removes the draft. The scope moves to the
 * end of the object, so the first keys are always the ones written longest ago.
 */
export function withDraft(drafts: Drafts, scope: string, text: string): Drafts {
  const { [scope]: _removed, ...rest } = drafts;
  void _removed;
  if (!text.trim()) return rest;
  const next: Drafts = { ...rest, [scope]: text.slice(0, MAX_DRAFT_LENGTH) };
  const scopes = Object.keys(next);
  for (const old of scopes.slice(0, Math.max(0, scopes.length - MAX_DRAFTS))) delete next[old];
  return next;
}
