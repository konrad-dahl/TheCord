// `@/lib/direct` for the host of the two-browser check of the direct messages (e2e/e2ee-direct.mjs): the real module, with the rule of who
// may message whom read from the in-memory database's member rows (two people may when they share a server), as the route tests do.
import { state } from "../e2ee-channels/host-shims";

export * from "../../src/lib/direct";

type Rows = { rows: { userId: string; serverId: string }[] };
export const mayMessage = async (a: string, b: string) => {
  const members = (state.db as unknown as { tables: { member: Rows } }).tables.member.rows;
  const servers = (id: string) => members.filter((m) => m.userId === id).map((m) => m.serverId);
  return servers(a).some((s) => servers(b).includes(s));
};
