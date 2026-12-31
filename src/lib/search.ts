/**
 * Message search, the parts the page needs: how short a query may be, and how the piece of a message shown with a hit is cut. The
 * search itself runs on the person's device, over the messages it has opened (src/lib/e2ee/dm-search.ts).
 */

/** A query shorter than this (after trimming) finds nothing, so a single typed letter does not list everything. */
export const MIN_QUERY_LENGTH = 2;

/** A piece of a snippet: text, and whether it is one of the matched words. */
export interface SnippetPart {
  text: string;
  match: boolean;
}

/** The text a snippet is cut from: the message without its mention tokens or control characters, white space folded. */
export function snippetSource(content: string): string {
  return content
    .replace(/<@[A-Za-z0-9_-]{1,64}>/g, "")
    .replace(/[\u0001\u0002]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The mark of a cut: a snippet that does not reach the start or the end of the message says so. */
export const SNIPPET_ELLIPSIS = "…";
