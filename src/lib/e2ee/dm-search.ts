/**
 * Search on the device (audit 2.2.12): a small inverted index of the messages this device has decrypted, kept in the same sealed
 * record as the messages. The server cannot read a message, so it cannot search one, and there is no searchable encryption: the
 * words never leave the device. A new device searches only what it has received.
 *
 * Words are lower-cased, split on anything that is not a letter or a digit, and stripped of accents (so "Åre" finds "are"). A
 * query is all of its words, the last one as a start of a word (so a person finds a word while still typing it).
 */
export interface SearchIndexData {
  /** word to the ids of the messages that hold it. */
  words: Record<string, string[]>;
}

export function tokenize(text: string): string[] {
  const seen = new Set<string>();
  for (const word of text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (word) seen.add(word);
  return [...seen];
}

export class SearchIndex {
  private words = new Map<string, Set<string>>();

  static from(data: SearchIndexData | undefined): SearchIndex {
    const index = new SearchIndex();
    for (const [word, ids] of Object.entries(data?.words ?? {})) index.words.set(word, new Set(ids));
    return index;
  }

  toJSON(): SearchIndexData {
    return { words: Object.fromEntries([...this.words].map(([word, ids]) => [word, [...ids]])) };
  }

  add(id: string, text: string): void {
    for (const word of tokenize(text)) {
      let ids = this.words.get(word);
      if (!ids) this.words.set(word, (ids = new Set()));
      ids.add(id);
    }
  }

  /** Removes a message from every word it was under; `text` is what it said, so only those words are visited. */
  remove(id: string, text: string): void {
    for (const word of tokenize(text)) {
      const ids = this.words.get(word);
      if (!ids) continue;
      ids.delete(id);
      if (ids.size === 0) this.words.delete(word);
    }
  }

  /** The ids of the messages that hold every word of the query (the last one as a prefix); empty for a query with no words. */
  search(query: string): string[] {
    const terms = tokenize(query);
    if (terms.length === 0) return [];
    const last = terms[terms.length - 1];
    const whole = terms.slice(0, -1);
    let found: Set<string> | null = null;
    const narrow = (ids: Iterable<string>) => {
      const next = new Set(ids);
      found = found === null ? next : new Set([...found].filter((id) => next.has(id)));
    };
    for (const term of whole) narrow(this.words.get(term) ?? []);
    const starts = new Set<string>();
    for (const [word, ids] of this.words) if (word.startsWith(last)) for (const id of ids) starts.add(id);
    narrow(starts);
    return [...(found ?? [])];
  }
}
