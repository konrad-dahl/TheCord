/**
 * What the pages of one browser tell each other without the server: that this person has just removed somebody, or a device of their
 * own. The pages share the device's state, so whoever hears it finds the removal there; the word itself says nothing but "look again".
 * A call in another tab closes its microphone on it, or goes on under the next key, also when the server keeps still.
 */
const nameOf = (profile: string) => `thecord-removal:${profile}`;

/** Tells every page of this person in this browser, the one that asked among them. */
export function removalTeller(profile: string): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(nameOf(profile));
  return () => channel.postMessage("removal");
}

/** Calls `listener` whenever a page of this person removes somebody or something. Answers how to stop. */
export function onRemoval(profile: string, listener: () => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(nameOf(profile));
  channel.onmessage = () => listener();
  return () => channel.close();
}
