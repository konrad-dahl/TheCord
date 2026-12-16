/**
 * The browser half of the end-to-end encryption work (D-0417): OpenMLS (RFC 9420, ciphersuite 0x004F, hybrid ML-KEM-768 and X25519) compiled to wasm and
 * run in a worker, with its state kept encrypted in IndexedDB and written under a Web Lock. Dark: every entry point asks for
 * the switch (`enabled`, from the server's `E2EE_ENABLED`) and refuses while it is off. See docs/decisions/e2ee-library.md.
 */
export { E2eeClient, E2eeRemoteError, type OpenOptions } from "./client";
export { E2eeDisabledError, e2eeEnabledValue, requireE2ee } from "./flag";
export { E2eeEngine, type ContactStatus, type DeviceState, type EngineDeps, type GroupSummary, type Received } from "./engine";
export { RECOVERY_LOSS_WARNING } from "./recovery";
export { E2eeApi, ApiError } from "./api";
