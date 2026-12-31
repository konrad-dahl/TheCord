/**
 * The servers a person turned notifications off for in the old browser-only setting: a JSON array of server ids. It is
 * read once, to move it to the account (see MutedServersMove), and then deleted. Anything else (nothing stored,
 * damaged text, a value of another shape) reads as no server, so a bad value never mutes anything.
 */
export function parseMutedServers(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? [...new Set(parsed.filter((id): id is string => typeof id === "string"))] : [];
  } catch {
    return [];
  }
}
