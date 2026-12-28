/**
 * The client half of the ten-minute rule. A destructive route, or the data export, answers 403 `{ error: "reverification_required" }` when the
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

/**
 * Asks the person for a fresh proof of the second factor through the same prompt, for a call that does not go through `fetch` here
 * (the end-to-end encryption worker makes its own requests). Answers false when there is no prompt or the person cancelled.
 */
export async function requestReverification(): Promise<boolean> {
  return prompt ? prompt() : false;
}

/** Whether an error is the 403 `reverification_required` a worker's request came back with (a status, and the name of the answer in its message). */
export function isStepUpError(error: unknown): boolean {
  const e = error as { status?: number; message?: string } | null;
  return e?.status === 403 && typeof e.message === "string" && e.message.includes("reverification_required");
}

/** Runs `action`; when a request in it is refused for a stale proof, asks for a fresh one and runs it once more. */
export async function withStepUp<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!isStepUpError(error) || !(await requestReverification())) throw error;
    return action();
  }
}
