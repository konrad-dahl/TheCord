const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|\s)+$/u;
/** The pictures a keyboard writes as text (©, ™, ↔) are letters to whoever writes them, unless the emoji form was asked for. */
const TEXT_SIGNS = /^[\u00a9\u00ae\u2000-\u25ff\s]+$/u;

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

/** Whether a message is one, two or three emoji and nothing else: it is drawn large and without a bubble. */
export function isEmojiOnly(text: string): boolean {
  const bare = text.trim();
  // The longest emoji there are (a family, a flag of a region) are under fifteen code units
  if (!bare || bare.length > 48 || !EMOJI.test(bare) || TEXT_SIGNS.test(bare)) return false;
  const signs = segmenter ? [...segmenter.segment(bare)].map((part) => part.segment) : [...bare];
  return signs.filter((sign) => sign.trim()).length <= 3;
}
