/**
 * What counts as a reaction: exactly one Unicode emoji. The server checks it before it stores anything, so a word, two
 * emoji or a string of HTML never becomes a reaction. The shapes accepted are
 *
 *  - a pictograph with an optional variation selector (U+FE0F) or skin tone, such as 👍, ❤️ and 👍🏽
 *  - zero-width-joiner sequences of those, such as 👩‍💻 and 🏳️‍🌈
 *  - a flag from two regional indicators (🇸🇪) or a tag sequence (🏴󠁧󠁢󠁥󠁮󠁧󠁿)
 *  - a keycap (1️⃣)
 *
 * The expression is built from strings because the project compiles for an older target than the `u` flag's property
 * escapes need to be written as literals.
 */

/** The longest reaction accepted, in UTF-16 units. The longest real sequences (families with skin tones) stay under it. */
export const MAX_EMOJI_LENGTH = 32;

/** The most different emoji one message holds. */
export const MAX_REACTIONS_PER_MESSAGE = 20;

const PICTOGRAPH = "\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})?";
const TAG_FLAG = "\\u{1F3F4}[\\u{E0020}-\\u{E007E}]+\\u{E007F}";
const ONE_EMOJI = new RegExp(
  `^(?:\\p{Regional_Indicator}{2}|[0-9#*]\\uFE0F?\\u20E3|${TAG_FLAG}|${PICTOGRAPH}(?:\\u200D${PICTOGRAPH})*)$`,
  "u",
);

/** A character that is an emoji by default only as text: it needs U+FE0F to show as the picture (❤ against ❤️). */
const TEXT_DEFAULT = new RegExp("^(?:\\p{Emoji}(?<!\\p{Emoji_Presentation}))$", "u");

/** Whether the text is exactly one emoji. */
export function isSingleEmoji(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_EMOJI_LENGTH && ONE_EMOJI.test(value);
}

/**
 * The form a reaction is stored in, so the same emoji typed two ways is one reaction: a lone character that is text by
 * default (❤, ☺) gets the variation selector the picker would have sent. Returns null for anything that is not one emoji.
 */
export function normalizeEmoji(value: unknown): string | null {
  if (!isSingleEmoji(value)) return null;
  const chars = [...value];
  if (chars.length === 1 && TEXT_DEFAULT.test(value) && !/[0-9#*]/.test(value)) return `${value}️`;
  return value;
}
