// The way into the end-to-end encrypted client from the chat client's bundle. It is a dynamic import, so the code, its Worker
// (`new Worker(new URL("./worker.ts", import.meta.url))` in src/lib/e2ee/client.ts) and the OpenMLS module (src/lib/e2ee/wasm.ts)
// are built into files of their own that are fetched when the first conversation opens, not with the first page.
export async function loadE2eeClient() {
  const { E2eeClient } = await import("@/lib/e2ee/client");
  return E2eeClient;
}
