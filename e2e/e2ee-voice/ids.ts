// Who and what the call check (e2e/e2ee-voice.mjs) is about, for its page and its host alike.
export const SERVER = "00000000-aaaa-4000-8000-000000000001";
export const GENERAL = "11111111-aaaa-4111-8111-111111111111";
export const LOUNGE = "33333333-aaaa-4333-8333-333333333333";
export const PEOPLE = {
  alice: { id: "u-alice", name: "Anna Svensson", role: "OWNER" },
  bob: { id: "u-bob", name: "Bertil Karlsson", role: "GUEST" },
  carol: { id: "u-carol", name: "Cecilia Lindqvist", role: "GUEST" },
} as const;
export type Name = keyof typeof PEOPLE;
export const CHANNELS = [
  { id: GENERAL, name: "general", kind: "TEXT" as const },
  { id: LOUNGE, name: "lounge", kind: "VOICE" as const },
].map((channel, position) => ({ ...channel, position, topic: null, isPrivate: false, serverId: SERVER, createdAt: "2026-12-30T09:00:00.000Z" }));
/** The person the browser is signed in as (the `mock-user` cookie). */
export const personOf = (cookie: string | undefined): Name => (/(?:^|; )mock-user=(alice|bob|carol)/.exec(cookie ?? "")?.[1] as Name | undefined) ?? "alice";
