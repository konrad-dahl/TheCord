import { createHash } from "node:crypto";
import { z } from "zod";
import { fromB64u } from "@/lib/e2ee/bytes";
import { DM_DOMAIN, ProtocolError, decodeBody, signedBytes, type Body } from "@/lib/e2ee/dm-protocol";
import { IdentityError, foldKeyLog, parseLogEntry, verify, type StoredLogEntry } from "@/lib/e2ee/identity";
import { decodeBytes } from "./bytes";
import { KEY_LOG_ENTRY_MAX_BYTES } from "./limits";
import { uuidSchema } from "./schemas";

/**
 * The evidence behind a report of an end-to-end encrypted direct message (audit 2.2.12, D-0417).
 *
 * The server cannot read a conversation, so a report carries what the reporter's own device can show: the message exactly as its
 * sender signed it (the bytes of the body and the signature of the sender's identity key, in the direct-message domain and bound
 * to the group) and the sender's key log from its first entry. `verifyEvidence` makes no use of the stored ciphertext, the
 * message's row or the reporter's word:
 *
 *  - the key log must be the server's own log for the sender, entry for entry, and must fold from its genesis (every signature
 *    and every rule of `foldKeyLog`), so a reporter cannot bring a log of their own making for the sender;
 *  - the signature must check against an identity key that log names, so a message the reporter wrote or altered fails;
 *  - the body must parse as a message or an edit, written by the sender.
 *
 * A message the sender has since deleted still verifies: nothing here reads the conversation. What the server keeps is the
 * evidence (for REPORT_EVIDENCE_DAYS) and a commitment, a hash over the signed message and the head of the log, which stays with
 * the report afterwards.
 */

/** How long the evidence of a report is kept (D-0417: 90 days), after which the report keeps its commitment and nothing else. */
export const REPORT_EVIDENCE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
export const evidenceExpiry = (from: Date): Date => new Date(from.getTime() + REPORT_EVIDENCE_DAYS * DAY_MS);

/** The signed body: at most what an envelope may hold (dm-protocol's MAX_ENVELOPE_BYTES). */
const CONTENT_MAX_BYTES = 40 * 1024;
/** The most entries of a key log a report may carry (a person with this many resets and device changes is not the case to serve). */
const KEY_LOG_MAX_ENTRIES = 50;

const bytes = (max: number, min: number) =>
  z
    .string()
    .max(Math.ceil((max * 4) / 3) + 4)
    .refine((text) => {
      const decoded = decodeBytes(text);
      return decoded !== null && decoded.length >= min && decoded.length <= max;
    }, "Not valid bytes");

/** What the reporter's client sends. Every byte string is base64url, canonical. */
export const evidenceSchema = z.strictObject({
  groupId: uuidSchema,
  senderId: z.string().min(1).max(100),
  content: bytes(CONTENT_MAX_BYTES, 2),
  signature: bytes(64, 64),
  keyLog: z
    .array(
      z.strictObject({
        seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        prevHash: bytes(32, 32),
        entry: bytes(KEY_LOG_ENTRY_MAX_BYTES, 1),
        hash: bytes(32, 32),
      }),
    )
    .min(1)
    .max(KEY_LOG_MAX_ENTRIES),
});
export type EvidenceInput = z.infer<typeof evidenceSchema>;

/** A row of the server's own key log for the sender, as the database holds it. */
export interface KeyLogRow {
  seq: bigint | number;
  prevHash: Uint8Array;
  entry: Uint8Array;
  hash: Uint8Array;
}

export type EvidenceRefusal = { ok: false; error: string };
export interface VerifiedEvidence {
  ok: true;
  /** What the signed body says: only a message or an edit is reportable. */
  body: Extract<Body, { k: "msg" | "edit" }>;
  /** The message's id: for an edit, the id of the message it changed. */
  messageId: string;
  /** SHA-256 over the group, the sender, the signed body, the signature and the head of the key log. */
  commitment: Buffer;
  /** The evidence as it is stored: the input as JSON text, bytes. */
  stored: Buffer;
}

const refusal = (error: string): EvidenceRefusal => ({ ok: false, error });
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.from(a).equals(Buffer.from(b));

/** The hash a report keeps after its evidence is gone. The fields are length-prefixed, so none can run into the next. */
export function commitmentOf(groupId: string, senderId: string, content: Uint8Array, signature: Uint8Array, logHead: Uint8Array): Buffer {
  const hash = createHash("sha256");
  hash.update("thecord/report-commitment/v1\0");
  for (const part of [Buffer.from(groupId), Buffer.from(senderId), content, signature, logHead]) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(part.length);
    hash.update(length);
    hash.update(part);
  }
  return hash.digest();
}

/**
 * Checks a report's evidence. `expect` is what the server knows for itself: the group of the conversation and the person who
 * is the other one in it. `serverLog` is the server's key log for the sender, in order. Never throws for bad evidence; answers
 * a refusal with a sentence the route can send.
 */
export async function verifyEvidence(input: EvidenceInput, expect: { groupId: string; senderId: string }, serverLog: KeyLogRow[]): Promise<VerifiedEvidence | EvidenceRefusal> {
  if (input.groupId !== expect.groupId) return refusal("The message is not from this conversation");
  if (input.senderId !== expect.senderId) return refusal("The message is not from the other person in this conversation");

  // The key log must be the server's own, entry for entry, from the first
  const chain: StoredLogEntry[] = [];
  for (const [index, row] of input.keyLog.entries()) {
    const own = serverLog[index];
    const entry = fromB64u(row.entry);
    if (!own || Number(own.seq) !== row.seq || !same(own.entry, entry) || !same(own.prevHash, fromB64u(row.prevHash)) || !same(own.hash, fromB64u(row.hash))) {
      return refusal("The key log is not the one this person has");
    }
    chain.push({ seq: row.seq, prevHash: row.prevHash, entry: row.entry, hash: row.hash });
  }

  // ... and must be a valid log: every signature, every rule
  const keys: Uint8Array[] = [];
  try {
    await foldKeyLog(expect.senderId, chain);
    for (const row of chain) {
      const identityKey = (await parseLogEntry(fromB64u(row.entry))).identityKey;
      if (!keys.some((known) => same(known, identityKey))) keys.push(identityKey);
    }
  } catch (error) {
    if (error instanceof IdentityError) return refusal("The key log is not valid");
    throw error;
  }

  // The signature must be one of the identity keys this person has had
  const content = fromB64u(input.content);
  const signature = fromB64u(input.signature);
  const signed = signedBytes(input.groupId, content);
  let genuine = false;
  for (const key of keys) {
    if (await verify(key, DM_DOMAIN, signed, signature)) {
      genuine = true;
      break;
    }
  }
  if (!genuine) return refusal("The signature does not match the person it names");

  let body: Body;
  try {
    body = decodeBody(content);
  } catch (error) {
    if (error instanceof ProtocolError) return refusal("The signed message is not a message");
    throw error;
  }
  if (body.k !== "msg" && body.k !== "edit") return refusal("Only a message can be reported");
  // The body is read and cleaned the way a receiver reads it; what is stored is what was signed
  const last = input.keyLog[input.keyLog.length - 1];
  return {
    ok: true,
    body,
    messageId: body.id,
    commitment: commitmentOf(input.groupId, input.senderId, content, signature, fromB64u(last.hash)),
    stored: Buffer.from(JSON.stringify({ v: 1, ...input }), "utf8"),
  };
}

/** What a reader of a report sees of stored evidence: the text, or null once it is gone. Anything that does not parse is gone. */
export function evidenceText(stored: Uint8Array | null): string | null {
  if (!stored) return null;
  try {
    const parsed = JSON.parse(Buffer.from(stored).toString("utf8")) as { content?: string };
    if (typeof parsed.content !== "string") return null;
    const body = decodeBody(fromB64u(parsed.content));
    return body.k === "msg" || body.k === "edit" ? body.text : null;
  } catch {
    return null;
  }
}

