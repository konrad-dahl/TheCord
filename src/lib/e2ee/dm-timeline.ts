import type { Body, FileRef, Quote } from "./dm-protocol";
import { SearchIndex, type SearchIndexData } from "./dm-search";

/**
 * One direct conversation as this device holds it, built from the messages it has decrypted. `apply` is the only thing that
 * changes it, and it is where the rules about who may do what live, so a hostile sender gets nothing a plain participant would
 * not: an edit or a delete changes a message only if its sender wrote it, a reaction is the sender's own, every sender has to be
 * one of the conversation's two people, and a message the device has seen once is not made again by a repeat.
 */
export interface StoredMessage {
  id: string;
  /** The sender's person id. */
  from: string;
  /** The number the server gave it in the group: the order. */
  seq: number;
  /** When the server stored it, shown when the order is not enough; never used to decide anything. */
  ts: number;
  text: string;
  reply?: Quote;
  files?: FileRef[];
  editedAt?: number;
  /**
   * The message as its sender signed it (the body's bytes and the signature, base64url), kept for a message from the other
   * person and replaced by an edit's: what a report of it carries, since only the signed bytes prove who wrote it. Absent on a
   * message this person wrote, and on one folded in before this was kept.
   */
  proof?: { content: string; signature: string };
  /** Emoji to the ids of the people who reacted. */
  reactions: Record<string, string[]>;
}

export interface ConversationState {
  v: 1;
  conversationId: string;
  groupId: string;
  /** The two people, as ids: the only senders `apply` takes. */
  participants: [string, string];
  /** The group's messages up to this number have been taken in (or were not for this device). */
  applied: number;
  /** The newest number the server said the group holds, when last asked: what unread counts from before a message is opened. */
  lastSeq: number;
  messages: Record<string, StoredMessage>;
  /** What was removed (an id is kept so that a late edit or reaction for it does nothing). */
  deleted: string[];
  index: SearchIndexData;
}

export const newConversation = (conversationId: string, groupId: string, participants: [string, string]): ConversationState => ({
  v: 1,
  conversationId,
  groupId,
  participants,
  applied: 0,
  lastSeq: 0,
  messages: {},
  deleted: [],
  index: { words: {} },
});

export type Effect = "message" | "edit" | "delete" | "reaction" | "ignored";

/**
 * Applies one signed, parsed message of the conversation. `from` is the person whose signature was checked, `at` when the
 * server stored it: a new message is shown with that time, not with the sender's clock.
 */
export function apply(state: ConversationState, from: string, seq: number, body: Body, index: SearchIndex, proof?: { content: string; signature: string }, at?: number): Effect {
  if (!state.participants.includes(from)) return "ignored";
  // A body that names a channel is for a server's group (channels.ts), never for a conversation
  if ("ch" in body && body.ch !== undefined) return "ignored";
  switch (body.k) {
    case "msg": {
      if (state.messages[body.id] || state.deleted.includes(body.id)) return "ignored";
      state.messages[body.id] = { id: body.id, from, seq, ts: at ?? body.ts, text: body.text, ...(body.reply ? { reply: body.reply } : {}), ...(body.files ? { files: body.files } : {}), ...(proof ? { proof } : {}), reactions: {} };
      index.add(body.id, body.text);
      return "message";
    }
    case "edit": {
      const target = state.messages[body.id];
      if (!target || target.from !== from) return "ignored";
      // An edit no newer than the one the message has is an old one sent again: it does not take the text back
      if (target.editedAt !== undefined && body.ts <= target.editedAt) return "ignored";
      index.remove(target.id, target.text);
      target.text = body.text;
      target.editedAt = body.ts;
      if (proof) target.proof = proof;
      index.add(target.id, target.text);
      return "edit";
    }
    case "del": {
      const target = state.messages[body.id];
      if (!target || target.from !== from) return "ignored";
      index.remove(target.id, target.text);
      delete state.messages[body.id];
      state.deleted.push(body.id);
      return "delete";
    }
    case "react": {
      const target = state.messages[body.id];
      if (!target) return "ignored";
      const people = target.reactions[body.emoji] ?? [];
      const has = people.includes(from);
      if (body.on === has) return "ignored";
      const next = body.on ? [...people, from] : people.filter((p) => p !== from);
      if (next.length === 0) delete target.reactions[body.emoji];
      else target.reactions[body.emoji] = next;
      return "reaction";
    }
    case "read":
    case "hreq":
    case "hsend":
    case "hack":
    case "nkey":
    case "build":
    case "admit":
      return "ignored";
  }
}

/** The messages in order (the group's numbers), oldest first. */
export const ordered = (state: ConversationState): StoredMessage[] => Object.values(state.messages).sort((a, b) => a.seq - b.seq);

/**
 * Unread messages, from what the server can say without opening anything and what the device has opened:
 *  - `pending`: group numbers after the last one this device has taken in, up to the newest the server holds. They may be messages,
 *    edits, reactions or deletes (the server cannot tell), so it is an upper bound until they are opened;
 *  - `exact`: opened messages from the other person after the person's read marker.
 * The badge is their sum.
 */
export function unread(state: ConversationState, me: string, readSeq: number): { exact: number; pending: number; total: number } {
  const exact = Object.values(state.messages).filter((m) => m.from !== me && m.seq > readSeq).length;
  const pending = Math.max(0, state.lastSeq - Math.max(state.applied, readSeq));
  return { exact, pending, total: exact + pending };
}
