const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

/**
 * The first character a person sees in a text: a whole emoji sequence (a family, a flag, a skin tone), or a letter with
 * its accent, never one piece of it. An empty text gives an empty string.
 */
export function firstGrapheme(text: string): string {
  if (!text) return "";
  if (segmenter) {
    for (const part of segmenter.segment(text)) return part.segment;
  }
  return [...text][0] ?? "";
}

/** The capital shown in a circle for a name: its first character whole, so a name that starts with an emoji never shows half of it. */
export function nameInitial(name: string): string {
  return firstGrapheme(name).toUpperCase();
}
