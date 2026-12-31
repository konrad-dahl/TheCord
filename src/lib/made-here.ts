/**
 * The servers this person has made in this browser and not opened since. The page of a new server tells the device (`madeServer` in
 * lib/e2ee/engine.ts), which then knows that nobody else can be in the server's encrypted group. Kept until it has been told: a page that
 * closes in between must not lose it. Ids only.
 */
const KEY = "tc-made-here";

function read(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}
function write(list: string[]): void {
  try {
    if (list.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // A browser that keeps nothing keeps no device either
  }
}

export const noteMadeHere = (serverId: string): void => write([...new Set([...read(), serverId])]);
export const madeHere = (serverId: string): boolean => read().includes(serverId);
export const toldMadeHere = (serverId: string): void => write(read().filter((id) => id !== serverId));
