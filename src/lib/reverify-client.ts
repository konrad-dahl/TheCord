/**
 * The client half of the ten-minute rule. A destructive route answers 403 `{ error: "reverification_required" }` when the
 * session's proof of the second factor is older than ten minutes; `fetchWithReverification` then asks the prompt
 * (<ReverificationHost>, mounted once in the page frame) for a fresh proof and sends the same request again. If the
 * person cancels, the original 403 is returned and the caller shows its own error as it does for any refusal.
 */
type Prompt = () => Promise<boolean>;

let prompt: Prompt | null = null;

/** Called by <ReverificationHost> when it mounts; returns the function that unregisters it. */
export function registerReverificationPrompt(next: Prompt): () => void {
  prompt = next;
  return () => {
    if (prompt === next) prompt = null;
  };
}

export async function isReverificationRequired(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  // A copy, so the caller can still read the body when this is not the answer we are looking for
  const copy = typeof response.clone === "function" ? response.clone() : response;
  const body = (await copy.json?.().catch(() => null)) as { error?: unknown } | null | undefined;
  return body?.error === "reverification_required";
}

export async function fetchWithReverification(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const first = await fetch(input, init);
  if (!(await isReverificationRequired(first)) || !prompt) return first;
  if (!(await prompt())) return first;
  return fetch(input, init);
}
