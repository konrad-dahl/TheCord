// What the real route handlers import from the rest of the app, stood in for in the host of the call check (e2e/e2ee-voice.mjs).
// The encryption routes run on their in-memory database and the voice routes on theirs, as in the route tests; the devices and the
// groups are the first one's for both, and the people in a voice room the second one's for both. Only the session is faked besides.
import { AsyncLocalStorage } from "node:async_hooks";
import { session } from "../../src/__tests__/e2ee-helpers";

export { NextRequest } from "next/server";

type Db = { prisma: object };
export const state: { e2ee: Db | null; voice: Db | null } = { e2ee: null, voice: null };

const voiceCall = new AsyncLocalStorage<true>();
/** Runs a voice route, or a function of lib/voice-db.ts, on the voice database. */
export const inVoice = <T>(work: () => Promise<T>): Promise<T> => voiceCall.run(true, work);

interface Rows {
  findMany: (args: { where: object }) => Promise<Record<string, unknown>[]>;
}
/** The join route asks for a device in the server's open group in one question, which the encryption database answers in two. */
const seated = {
  findFirst: async ({ where: { group, ...own } }: { where: { group: object } }) => {
    const { e2eeGroupMember, e2eeGroup } = state.e2ee!.prisma as Record<string, Rows>;
    const open = new Set((await e2eeGroup.findMany({ where: group })).map((row) => row.id));
    return (await e2eeGroupMember.findMany({ where: own })).find((row) => open.has(row.groupId)) ?? null;
  },
};

export const prisma = new Proxy(
  {},
  {
    get: (_target, key) => {
      const table = String(key);
      if (table === "e2eeGroupMember" && voiceCall.getStore() === true) return seated;
      const voice = table === "voiceParticipant" || (voiceCall.getStore() === true && !table.startsWith("e2ee"));
      return ((voice ? state.voice : state.e2ee)!.prisma as never)[key];
    },
  },
);
export const getAcceptedUser = async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null });
export const requireFreshProof = async () => null;
export const headers = async () => new Headers();
