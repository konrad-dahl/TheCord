/** How many colours there are: `.tint-0` to `.tint-10` in theme.scss. */
export const TINTS = 11;

/**
 * The colour of a person or a server, from their id alone: the same for everybody and on every device, with nothing stored about it.
 * The class sets `--tint` (the fill of a picture's place, with ink on it) and `--tint-text` (the same colour as text, one shade per
 * theme). Two people can get the same one; the colours differ from each other enough to be told apart side by side.
 */
export function tintOf(id: string): string {
  // FNV-1a, stirred at the end so that ids that differ in one character at the end land far apart
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3eab);
  hash ^= hash >>> 12;
  return `tint-${(hash >>> 0) % TINTS}`;
}
