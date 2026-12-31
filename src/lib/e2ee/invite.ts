import { fromB64u, toB64u, utf8, text } from "./bytes";

/**
 * The link of an invite when the encryption is on: the invite page address followed by `#<token>.<key>`. The token is the secret the server knows (it finds the
 * invite with it, as before); the key is 32 random bytes that only the link holds, and with it the card of the invite is sealed
 * in the browser of whoever made the link: the server keeps the sealed bytes and answers a preview with them, so it never has the
 * name in the answer and the key is not in anything it receives (a fragment is not sent). Whoever opens the link opens the card
 * with the key, sees the name, and can only ask: the request is approved by an owner or a moderator, and that approval is what
 * lets a device ask for a place in the group, so a link that leaks yields a pending request and nothing a member reads.
 *
 * The card is AES-256-GCM under the key, with associated data that names this use; the bytes are the 12-byte nonce and the sealed
 * text. The key is made for one link, so a card moved to another link does not open there. The card is sealed before the link
 * exists (the server makes the token and the key is the client's), so the token is not part of what it binds.
 *
 * The key of a link is kept nowhere. It is derived (HKDF-SHA256) from the server's name key, which the members' devices hold
 * (names.ts), with the card's own nonce as the salt and the server's id in the info. So every device of an owner or a moderator can
 * write the whole link again from the card the server hands back, and the link gives nobody the name key. Whoever holds the name key
 * can open the card, and they can read the name already.
 */

const DOMAIN = "thecord/invite-preview/v1";
const KEY_DOMAIN = "thecord/invite-link-key/v1";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;

/** What the card says. Nothing here is a secret from the person the link is for; it is hidden from the server and from anyone without the link. */
export interface InviteCard {
  v: 1;
  /** The server's name, as the person who made the link wrote it. */
  name: string;
}

export interface InviteLink {
  /** What the server is sent: the invite's token. */
  token: string;
  /** The key of the card, 32 bytes; never sent. */
  key: Uint8Array;
}

const subtle = () => globalThis.crypto.subtle;

async function aesKey(key: Uint8Array, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  if (key.length !== KEY_BYTES) throw new Error("An invite key is 32 bytes");
  return subtle().importKey("raw", key as BufferSource, "AES-GCM", false, [usage]);
}

const aad = () => utf8(DOMAIN) as BufferSource;

/** A new key for a link (the token is the one the server made). */
export function newInviteKey(): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(KEY_BYTES));
}

/** Seals the card of the invite with the key. Send the result as `preview` in the body of `POST /api/servers/[id]/invite/regenerate`. */
export async function sealInviteCard(
  key: Uint8Array,
  card: Omit<InviteCard, "v">,
  nonce: Uint8Array = globalThis.crypto.getRandomValues(new Uint8Array(NONCE_BYTES)),
): Promise<Uint8Array> {
  const sealed = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce as BufferSource, additionalData: aad() }, await aesKey(key, "encrypt"), utf8(JSON.stringify({ v: 1, name: card.name })) as BufferSource));
  const out = new Uint8Array(nonce.length + sealed.length);
  out.set(nonce);
  out.set(sealed, nonce.length);
  return out;
}

/** Opens the card the server answered a preview with (`encryptedPreview`, base64url). Throws when it is not the card of this link. */
export async function openInviteCard(key: Uint8Array, encryptedPreview: string): Promise<InviteCard> {
  const bytes = fromB64u(encryptedPreview);
  if (bytes.length < NONCE_BYTES + 16) throw new Error("The card of the invite is too short");
  const plain = await subtle().decrypt(
    { name: "AES-GCM", iv: bytes.slice(0, NONCE_BYTES) as BufferSource, additionalData: aad() },
    await aesKey(key, "decrypt"),
    bytes.slice(NONCE_BYTES) as BufferSource,
  );
  const card = JSON.parse(text(new Uint8Array(plain))) as Partial<InviteCard>;
  if (card.v !== 1 || typeof card.name !== "string") throw new Error("The card of the invite is not one this version reads");
  return { v: 1, name: card.name };
}

/** The key of the link whose card starts with this nonce, from a name key of the server. */
async function linkKey(nameKey: Uint8Array, serverId: string, nonce: Uint8Array): Promise<Uint8Array> {
  const base = await subtle().importKey("raw", nameKey as BufferSource, "HKDF", false, ["deriveBits"]);
  const info = utf8(`${KEY_DOMAIN}|${serverId}`) as BufferSource;
  return new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: nonce as BufferSource, info }, base, KEY_BYTES * 8));
}

/** A new card for a link of this server, and the key that opens it. */
export async function sealLinkCard(nameKey: Uint8Array, serverId: string, name: string): Promise<{ key: Uint8Array; card: Uint8Array }> {
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const key = await linkKey(nameKey, serverId, nonce);
  return { key, card: await sealInviteCard(key, { name }, nonce) };
}

/**
 * The key of a link from its card (base64url), or null when none of these name keys made a card with this name. The name is compared
 * because a former member holds an old name key: with the server's help they could put a card of their own in the link's place.
 */
export async function linkKeyOf(nameKeys: Uint8Array[], serverId: string, encryptedPreview: string, name: string): Promise<Uint8Array | null> {
  for (const nameKey of nameKeys) {
    try {
      const key = await linkKey(nameKey, serverId, fromB64u(encryptedPreview).slice(0, NONCE_BYTES));
      return (await openInviteCard(key, encryptedPreview)).name === name ? key : null;
    } catch {
      // Sealed under another key
    }
  }
  return null;
}

/** The fragment of the link, without the `#`: `<token>.<key>`. */
export function inviteFragment(link: InviteLink): string {
  return `${link.token}.${toB64u(link.key)}`;
}

/** The token and the key of a fragment (with or without the `#`), or null when it has no key: a link of the first kind, which has none. */
export function parseInviteFragment(fragment: string): InviteLink | null {
  const match = /^#?([A-Za-z0-9_-]{6,64})\.([A-Za-z0-9_-]{43})$/.exec(fragment);
  if (!match) return null;
  const key = fromB64u(match[2]);
  return key.length === KEY_BYTES ? { token: match[1], key } : null;
}
