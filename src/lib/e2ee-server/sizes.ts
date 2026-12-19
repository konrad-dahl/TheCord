/**
 * Sizes the browser needs as well as the server. This file imports nothing, so a page that takes a size from here does not load
 * `limits.ts`, which makes Buffers when it is read and has no place in a browser.
 */

/** The sealed card of an invite (the server's name under a key that is in the fragment of the link): a nonce, a short text and a tag. */
export const INVITE_PREVIEW_MAX_BYTES = 512;
