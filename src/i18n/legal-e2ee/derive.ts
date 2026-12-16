import type { LegalBlock, LegalDoc } from "../dictionary";

export type Section = LegalDoc["sections"][number];

/**
 * A text for the encrypted service made from the text of the service as it runs today: the sections it keeps are the base's own
 * (so a correction made there reaches both), the ones that change are replaced by title, and new ones are put after a named
 * section. A title that is not in the base throws, so a renamed section cannot silently leave the old text in place.
 */
export function derive(
  base: LegalDoc,
  change: { applies: string; replace?: Record<string, Section>; after?: Record<string, Section[]>; description?: string },
): LegalDoc {
  const titles = new Set(base.sections.map((s) => s.title));
  for (const title of [...Object.keys(change.replace ?? {}), ...Object.keys(change.after ?? {})]) {
    if (!titles.has(title)) throw new Error(`No section called "${title}" in "${base.title}"`);
  }
  const sections: Section[] = [];
  for (const section of base.sections) {
    sections.push(change.replace?.[section.title] ?? section);
    sections.push(...(change.after?.[section.title] ?? []));
  }
  return { ...base, applies: change.applies, description: change.description ?? base.description, sections };
}

/** The list of a block: throws when the block is not a list, so an index that has moved is caught at once. */
export function listAt(blocks: LegalBlock[], index: number): string[] {
  const block = blocks[index];
  if (!Array.isArray(block)) throw new Error(`Block ${index} is not a list`);
  return block;
}

/** An item of a list that the base's own text begins with `start` (its bold label), so a reused item is the one meant. */
export function item(list: string[], index: number, start: string): string {
  const found = list[index];
  if (found === undefined || !found.startsWith(start)) throw new Error(`Item ${index} should begin with ${start}`);
  return found;
}

export const sectionOf = (doc: LegalDoc, title: string): Section => {
  const found = doc.sections.find((s) => s.title === title);
  if (!found) throw new Error(`No section called "${title}"`);
  return found;
};

/** A block that is a paragraph, which the base's own text begins with `start`. */
export function blockAt(blocks: LegalBlock[], index: number, start: string): string {
  const found = blocks[index];
  if (typeof found !== "string" || !found.startsWith(start)) throw new Error(`Block ${index} should begin with ${start}`);
  return found;
}

/** The item of a list that begins with `start`, wherever it sits: the Swedish list's order need not be the English one's. */
export function pick(list: string[], start: string): string {
  const found = list.filter((entry) => entry.startsWith(start));
  if (found.length !== 1) throw new Error(`Expected one item beginning ${start}, found ${found.length}`);
  return found[0];
}
