import { emailOf, isSealed, sealedColumns } from "./address";
import { prisma } from "./prisma";

/** After a release the version before it still runs for a moment and writes an address as it is; this waits until it is gone. */
const FIRST_RUN_MS = 3 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Seals every address that is not sealed under the current key: the ones from before addresses were sealed, and all of them
 * after the key was changed (docs/engineering.md, "Changing the key"). A row changes only while it holds what was read, so
 * an address that the sign-in writes at the same moment is never overwritten. Returns how many it sealed.
 */
export async function sealAddresses(): Promise<number> {
  const rows = await prisma.user.findMany({ select: { id: true, sealedEmail: true, emailHash: true } });
  let sealed = 0;
  for (const row of rows) {
    if (isSealed(row)) continue;
    try {
      const { count } = await prisma.user.updateMany({ where: { id: row.id, sealedEmail: row.sealedEmail }, data: sealedColumns(row.id, emailOf(row)) });
      sealed += count;
    } catch (error) {
      // One row that cannot be opened or written must not keep the others readable. The id only: an error can carry the values
      console.error("address not sealed:", row.id, error instanceof Error ? error.name : "unknown");
    }
  }
  if (sealed) console.log(`addresses sealed: ${sealed}`);
  return sealed;
}

/** Started once per process by src/instrumentation.ts: some minutes after the start and once a day. It does not keep the process alive. */
export function startAddressSealing(): void {
  const globalState = globalThis as unknown as { thecordAddressSealing?: ReturnType<typeof setInterval> };
  if (globalState.thecordAddressSealing) return;
  const run = () => sealAddresses().catch((error) => console.error("sealing addresses failed:", error instanceof Error ? error.name : "unknown"));
  setTimeout(run, FIRST_RUN_MS).unref?.();
  globalState.thecordAddressSealing = setInterval(run, DAY_MS);
  globalState.thecordAddressSealing.unref?.();
}
