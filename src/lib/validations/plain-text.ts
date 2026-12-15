import { z } from "zod";

/**
 * Free text that is shown as plain text: a server's description and a channel's topic. The text is cleaned before it is
 * checked, so what is stored is what the check saw: control characters, line and paragraph breaks, the direction marks
 * and isolates (they flip the text after them), zero-width characters and the byte order mark are replaced by a space,
 * runs of white space become one space and the ends are trimmed. Markup is not stripped and not interpreted: the text is
 * only ever placed in the page as a text node, never as HTML.
 */
const UNSAFE_TEXT_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u206f\ufeff]/g;

/** The text as it is stored. */
export function cleanPlainText(raw: string): string {
  return raw.normalize("NFC").replace(UNSAFE_TEXT_CHARS, " ").replace(/\s+/g, " ").trim();
}

/** The length a person counts: characters, an emoji being one. */
export function characterCount(text: string): number {
  return [...text].length;
}

/**
 * A schema for an optional free text of at most `max` characters: cleaned, and an empty text becomes null (which clears
 * the field). The message is the error a longer text is refused with.
 */
export function plainTextSchema(max: number, tooLong: string) {
  return z
    .string()
    .transform(cleanPlainText)
    .refine((text) => characterCount(text) <= max, tooLong)
    .transform((text) => (text === "" ? null : text));
}
