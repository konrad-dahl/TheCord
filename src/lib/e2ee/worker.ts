import { E2eeApi } from "./api";
import { HttpFileTransport } from "./dm-http";
import { E2eeEngine } from "./engine";
import { createHandler } from "./handler";
import { IdbKeyStore, IdbStateStore, openDatabase } from "./idb";
import { webLocks } from "./locks";
import type { Reply, Request } from "./rpc";
import { Vault } from "./vault";
import { loadMls } from "./wasm";
import { removalTeller } from "@/lib/removal-word";

/**
 * The worker: OpenMLS, the encrypted state and the requests to the routes all live here, off the page's thread. The page asks
 * through `client.ts`; the first message starts the engine and is refused while the switch is off (handler.ts).
 */
const scope = self as unknown as { onmessage: ((event: { data: Request }) => void) | null; postMessage(message: Reply): void };

const handle = createHandler(async (options) => {
  const [Mls, db] = await Promise.all([loadMls(), openDatabase()]);
  return E2eeEngine.create({
    enabled: options.enabled,
    profile: options.profile,
    Mls,
    store: new IdbStateStore(db),
    vault: new Vault(new IdbKeyStore(db)),
    locks: webLocks(),
    api: new E2eeApi((input, init) => fetch(input, init), options.apiBase),
    files: new HttpFileTransport((input, init) => fetch(input, init)),
    removing: removalTeller(options.profile),
  });
});

scope.onmessage = (event) => {
  handle(event.data).then((reply) => scope.postMessage(reply));
};
