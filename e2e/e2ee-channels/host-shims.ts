// What the real /api/e2ee route handlers import from the rest of the app, stood in for in the host of the two-browser channel
// check (e2e/e2ee-channels.mjs): the database is the in-memory one the route tests use, the person is whoever the request is made
// as, and the second-factor gate lets everyone through. The routes themselves are the real ones.
import { session } from "../../src/__tests__/e2ee-helpers";

/** The database of the run (`createFakeE2eeDb()`), set by the script before the first request. */
export const state: { db: { prisma: unknown } | null } = { db: null };

export const prisma = new Proxy({}, { get: (_target, key) => (state.db!.prisma as never)[key] });
export const getAcceptedUser = async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null });
export const requireFreshProof = async () => null;
export const headers = async () => new Headers();
