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

/**
 * What is left of a text when the invisible characters are not counted: white space, zero-width characters, the
 * direction marks, the soft hyphen, the combining grapheme joiner, the invisible math operators and the Hangul and
 * Braille fillers. A text with nothing else in it shows nothing, so it is no text.
 */
const INVISIBLE_CHARS = /[\s\u00ad\u034f\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0]/g;

/** Whether a text shows nothing at all. */
export function isBlankText(text: string): boolean {
  return text.replace(INVISIBLE_CHARS, "") === "";
}

/**
 * What is not kept of a message: control characters other than the tab and the line break, the direction overrides,
 * embeddings and isolates (they flip the text after them) and the byte order mark. Zero-width joiners stay: emoji
 * sequences and several scripts need them.
 */
const UNSAFE_MESSAGE_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/**
 * A message as it is stored: line breaks are \n, the unsafe characters are removed, the ends are trimmed, and a text of
 * nothing but invisible characters is empty. The line breaks and spacing inside the text are the sender's own.
 */
export function cleanMessageText(raw: string): string {
  const text = raw
    .replace(/\r\n?|\u2028|\u2029/g, "\n")
    .replace(UNSAFE_MESSAGE_CHARS, "")
    .trim();
  return isBlankText(text) ? "" : text;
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
