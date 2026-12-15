import { useSyncExternalStore } from "react";
import { passkeysSupported } from "@/lib/second-factor-client";

const never = () => () => {};

/** Whether this browser can use passkeys: true on the server's render, the browser's own answer after that. */
export function usePasskeySupport(): boolean {
  return useSyncExternalStore(never, passkeysSupported, () => true);
}
