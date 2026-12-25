import { z } from "zod";
import { bytesSchema } from "./e2ee-server/bytes";
import { INVITE_PREVIEW_MAX_BYTES } from "./e2ee-server/sizes";

/**
 * The names of a server on end-to-end encryption (D-0417, D-0423; audit 2.2.14 and the cut-over card). The server's name and each
 * channel's name are sealed in the browser of a member under a key the server never holds (`src/lib/e2ee/names.ts` says how), and
 * the database keeps the sealed bytes in `nameSealed`. The plain `name` column stays, because the schema asks for one and every
 * reader of it still works, but it then holds the row's own id: nothing a person typed, so a dump names no server and no channel.
 *
 * The server checks only that the bytes are the size of a sealed name. It cannot tell a name from random bytes, and it must not be
 * able to: that is what makes the column opaque.
 */

/** A sealed name is a version byte, the key's version (4 bytes), a nonce (12), at least one byte and the tag (16). */
export const SEALED_NAME_MIN_BYTES = 34;
/** The same ceiling as the sealed card of an invite: a name of 32 or 100 characters in any script is well under it. */
export const SEALED_NAME_MAX_BYTES = INVITE_PREVIEW_MAX_BYTES;

export const sealedNameSchema = bytesSchema(SEALED_NAME_MAX_BYTES, SEALED_NAME_MIN_BYTES);

/** What the owner sends with the switch: the sealed name of the server and of every one of its channels, by channel id. */
export const switchNamesSchema = z.strictObject({
  server: sealedNameSchema,
  channels: z.record(z.string().min(1).max(64), sealedNameSchema),
});
export type SwitchNames = z.infer<typeof switchNamesSchema>;
/** The same names as they travel in the request: base64url text, which is what a device sends and what `SwitchNames` is parsed from. */
export type SwitchNamesOnWire = z.input<typeof switchNamesSchema>;

/**
 * What a page, an API answer or an event may carry as a server's name. A server on end-to-end encryption holds its own id in the
 * `name` column (the real name is sealed), so the id is never sent in the name's place: the name is empty, `nameSealed` says so, and a
 * device that holds the key opens the sealed bytes. A reader that has no device (the main origin, an export, a push) shows a placeholder.
 */
export const shownName = (row: { name: string; nameSealed?: Uint8Array | null }): string => (row.nameSealed ? "" : row.name);

/** The words an export or a server-written text uses for a name that only a member's device can open (the pages use the dictionary's). */
export const SEALED_SERVER_TEXT = "Encrypted server";
export const SEALED_CHANNEL_TEXT = "Encrypted channel";

/** A new row's id and the placeholder its `name` holds: the same text, so it is unique wherever a name has to be. */
export function opaqueId(): { id: string; name: string } {
  const id = globalThis.crypto.randomUUID();
  return { id, name: id };
}

/** A sealed name as the clients receive it (base64url), or null for a name that is not sealed. */
export const sealedOnWire = (bytes: Uint8Array | null | undefined): string | null => (bytes ? Buffer.from(bytes).toString("base64url") : null);
