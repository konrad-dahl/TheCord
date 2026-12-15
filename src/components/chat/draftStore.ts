import { parseDrafts, withDraft } from "@/lib/drafts";

/** Read and write drafts in the browser's local storage under `drafts`; a browser that refuses storage keeps none. */

function readRaw(): string | null {
  try {
    return localStorage.getItem("drafts");
  } catch {
    return null;
  }
}

export function loadDraft(scope: string): string {
  return parseDrafts(readRaw())[scope] ?? "";
}

/** Keep `text` as the draft of `scope`; an empty text removes it. */
export function saveDraft(scope: string, text: string): void {
  const next = withDraft(parseDrafts(readRaw()), scope, text);
  try {
    if (Object.keys(next).length === 0) localStorage.removeItem("drafts");
    else localStorage.setItem("drafts", JSON.stringify(next));
  } catch {
    // Storage is full or switched off: the draft is simply not kept
  }
}

/** Remove every draft: what a person was typing does not stay in the browser after they sign out. */
export function clearDrafts(): void {
  try {
    localStorage.removeItem("drafts");
  } catch {
    // Storage is switched off: there is nothing kept to remove
  }
}
