/**
 * The switch on every entry point of the browser half of the end-to-end encryption work. The server reads
 * `E2EE_ENABLED=true` from its environment (src/lib/e2ee-server/flag.ts); a browser cannot read that, so the page is
 * handed the answer (a server component passes `e2eeEnabled()` down) and gives it to the entry points of this package.
 * With it off every entry point refuses before it starts a worker, opens a database, takes a lock or makes a request, so a
 * deploy of this code changes nothing a person can see.
 */
export class E2eeDisabledError extends Error {
  constructor() {
    super("End-to-end encryption is not enabled");
    this.name = "E2eeDisabledError";
  }
}

/** The same rule as the server's: on only when the value is the text `true`. */
export function e2eeEnabledValue(value: string | undefined): boolean {
  return value === "true";
}

/** Throws unless the switch is on. Called first by every entry point. */
export function requireE2ee(enabled: boolean): void {
  if (enabled !== true) throw new E2eeDisabledError();
}
