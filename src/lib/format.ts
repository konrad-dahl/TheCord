import { readMentionToken } from "./mentions";

/**
 * The formatting of a message: **bold**, *italic*, `inline code`, fenced code blocks and http(s) links. `parseMessage`
 * turns the stored text into a small tree of plain data, and the component that shows it (FormattedText) builds React
 * elements from that tree. Nothing here makes markup: a `<script>` or an `<img onerror=...>` in the text is text, and so
 * is a `javascript:` or `data:` address, because only a parsed http or https address ever becomes a link.
 *
 * What a parser must not do is lose the person's text, so an opener with no closer (a lone `*`, an unclosed fence)
 * stays as the characters typed. A mention token (`<@userId>`) is a node of its own and works inside bold and italic.
 * The contents of inline code and of a code block are kept exactly as written.
 */

export type Inline =
  | { type: "text"; text: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; text: string }
  | { type: "mention"; userId: string };

export type Block =
  | { type: "text"; children: Inline[] }
  | { type: "code"; text: string; lang: string | null };

/** Emphasis inside emphasis stops here; deeper markers stay text. Bold in italic in bold is already more than anyone writes. */
const MAX_DEPTH = 4;

/** A language label after the opening fence: short, and only characters that are harmless as an attribute value. */
const FENCE_LANG = /^([A-Za-z0-9+#._-]{1,20})\r?\n/;

/** The longest address turned into a link. */
const MAX_URL_LENGTH = 2000;

/** The whole message as blocks: runs of formatted text, and code blocks between them. */
export function parseMessage(content: string): Block[] {
  const blocks: Block[] = [];
  let textStart = 0;
  let search = 0;

  while (search < content.length) {
    const open = content.indexOf("```", search);
    if (open === -1) break;
    const close = content.indexOf("```", open + 3);
    if (close === -1) break;

    const inner = content.slice(open + 3, close);
    if (inner.trim() === "") {
      // An empty fence is no block: its backticks are text.
      search = close + 3;
      continue;
    }

    pushText(blocks, content.slice(textStart, open).replace(/\r?\n$/, ""));
    const lang = FENCE_LANG.exec(inner);
    const body = (lang ? inner.slice(lang[0].length) : inner.replace(/^\r?\n/, "")).replace(/\r?\n$/, "");
    blocks.push({ type: "code", text: body, lang: lang ? lang[1] : null });
    textStart = close + 3;
    search = textStart;
  }

  pushText(blocks, content.slice(textStart).replace(/^\r?\n/, ""));
  return blocks;
}

function pushText(blocks: Block[], text: string): void {
  if (text !== "") blocks.push({ type: "text", children: parseInline(text) });
}

/** One run of text as inline nodes. */
export function parseInline(text: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  const closers: Closers = new Map();
  let buffer = "";
  const flush = () => {
    if (buffer !== "") out.push({ type: "text", text: buffer });
    buffer = "";
  };

  let i = 0;
  while (i < text.length) {
    const char = text[i];

    if (char === "`") {
      const code = readCode(text, i);
      if (code) {
        flush();
        out.push({ type: "code", text: code.text });
        i = code.end;
      } else {
        // A run of backticks with no partner is text, the whole run, so its tail is not taken for an opener.
        const run = runLength(text, i, "`");
        buffer += text.slice(i, i + run);
        i += run;
      }
      continue;
    }

    if (char === "<") {
      const token = readMentionToken(text, i);
      if (token) {
        flush();
        out.push({ type: "mention", userId: token.userId });
        i += token.length;
        continue;
      }
    }

    if ((char === "h" || char === "H") && (i === 0 || !/[A-Za-z0-9]/.test(text[i - 1]))) {
      const link = readLink(text, i);
      if (link) {
        flush();
        out.push({ type: "link", href: link.href, text: link.text });
        i += link.text.length;
        continue;
      }
    }

    if (char === "*") {
      const emphasis = depth < MAX_DEPTH ? readEmphasis(text, i, closers) : null;
      if (emphasis) {
        flush();
        const children = parseInline(emphasis.inner, depth + 1);
        out.push(
          emphasis.marker === "***"
            ? { type: "strong", children: [{ type: "em", children }] }
            : { type: emphasis.marker === "**" ? "strong" : "em", children },
        );
        i = emphasis.end;
      } else {
        // The whole run, so "***" with no closer does not leave "**" to be tried again from the second star.
        const run = runLength(text, i, "*");
        buffer += text.slice(i, i + run);
        i += run;
      }
      continue;
    }

    buffer += char;
    i++;
  }

  flush();
  return out;
}

function runLength(text: string, from: number, char: string): number {
  let end = from;
  while (text[end] === char) end++;
  return end - from;
}

/** `code` between two runs of the same number of backticks; null when there is no partner or nothing between. */
function readCode(text: string, i: number): { text: string; end: number } | null {
  const size = runLength(text, i, "`");
  let j = i + size;
  while (j < text.length) {
    if (text[j] !== "`") {
      j++;
      continue;
    }
    const run = runLength(text, j, "`");
    if (run === size) {
      let body = text.slice(i + size, j);
      if (body === "") return null;
      // `` `tick` `` writes a backtick in code: one space on each side is padding, unless the code is only spaces.
      if (body.length > 2 && body.startsWith(" ") && body.endsWith(" ") && body.trim() !== "") body = body.slice(1, -1);
      return { text: body, end: j + run };
    }
    j += run;
  }
  return null;
}

/** An http or https address starting at i, with the punctuation of the sentence around it left out. Null for anything else. */
function readLink(text: string, i: number): { href: string; text: string } | null {
  const match = /^https?:\/\/[^\s<>`]+/i.exec(text.slice(i, i + MAX_URL_LENGTH + 1));
  if (!match) return null;

  let candidate = match[0];
  for (;;) {
    const last = candidate[candidate.length - 1];
    if (".,;:!?'\"*_~".includes(last)) {
      candidate = candidate.slice(0, -1);
    } else if ((last === ")" || last === "]" || last === "}") && unbalanced(candidate, last)) {
      candidate = candidate.slice(0, -1);
    } else {
      break;
    }
  }
  if (candidate.length > MAX_URL_LENGTH) return null;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") return null;
  return { href: url.href, text: candidate };
}

/** More closing than opening brackets of this kind: the last one belongs to the sentence ("(see https://a.com)"). */
function unbalanced(text: string, closing: string): boolean {
  const opening = closing === ")" ? "(" : closing === "]" ? "[" : "{";
  return text.split(closing).length > text.split(opening).length;
}

/** What `readEmphasis` found: the marker, the text between the markers, and where the text goes on. */
interface Emphasis {
  marker: "*" | "**" | "***";
  inner: string;
  end: number;
}

function readEmphasis(text: string, i: number, closers: Closers): Emphasis | null {
  const run = runLength(text, i, "*");
  const marker = run >= 3 ? "***" : run === 2 ? "**" : "*";
  // The opening marker has to touch the text it opens: "2 * 3 * 4" is arithmetic.
  const first = text[i + marker.length];
  if (first === undefined || /\s/.test(first)) return null;

  const close = findClose(text, i + marker.length, marker, closers);
  if (close === null) return null;
  return { marker, inner: text.slice(i + marker.length, close), end: close + marker.length };
}

/** Where each search for a closing marker ended, by marker and start, so nested searches never repeat (null: no closer). */
type Closers = Map<string, number | null>;

/**
 * Where the closing marker starts. A marker closes only after text it touches, never after a space. The search steps over
 * inline code, and over emphasis nested inside it (a bold run inside italic, an italic run inside bold).
 */
function findClose(text: string, from: number, marker: "*" | "**" | "***", closers: Closers): number | null {
  const key = `${marker}:${from}`;
  const known = closers.get(key);
  if (known !== undefined) return known;
  const found = scan(text, from, marker, closers);
  closers.set(key, found);
  return found;
}

function scan(text: string, from: number, marker: "*" | "**" | "***", closers: Closers): number | null {
  let j = from;
  while (j < text.length) {
    const char = text[j];

    if (char === "`") {
      const code = readCode(text, j);
      j = code ? code.end : j + runLength(text, j, "`");
      continue;
    }
    if (char !== "*") {
      j++;
      continue;
    }

    const run = runLength(text, j, "*");
    const touches = j > from && !/\s/.test(text[j - 1]);

    if (marker === "***") {
      if (touches && run >= 3) return j;
    } else if (marker === "**") {
      if (touches && run >= 2) {
        // "**a *b***": a lone star still open inside means the last two stars close the bold and the first one closes the italic.
        const odd = run === 3 && loneStars(text.slice(from, j)) % 2 === 1;
        return odd ? j + 1 : j;
      }
      if (run === 1) {
        const next = text[j + 1];
        const nested = next !== undefined && !/\s/.test(next) ? findClose(text, j + 1, "*", closers) : null;
        if (nested) {
          j = nested + 1;
          continue;
        }
      }
    } else {
      if (touches && run === 1) return j;
      if (run >= 2) {
        const next = text[j + 2];
        const nested = next !== undefined && !/\s/.test(next) ? findClose(text, j + 2, "**", closers) : null;
        if (nested) {
          j = nested + 2;
          continue;
        }
      }
    }
    j += run;
  }
  return null;
}

/** How many stars stand alone (a run of exactly one) in a piece of text, code left out. */
function loneStars(text: string): number {
  let count = 0;
  let j = 0;
  while (j < text.length) {
    if (text[j] === "`") {
      const code = readCode(text, j);
      j = code ? code.end : j + runLength(text, j, "`");
    } else if (text[j] === "*") {
      const run = runLength(text, j, "*");
      if (run === 1) count++;
      j += run;
    } else {
      j++;
    }
  }
  return count;
}
