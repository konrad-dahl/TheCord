/**
 * True in the chat client's own bundle (scripts/build-chat-client.mjs writes it in when it builds), false everywhere else. That client
 * is served only where end-to-end encryption is on, so nothing it is told while it runs may send it back to readable text: this is a
 * fact of the signed build, and no answer of the server is asked for it. The components it shares with the Next pages leave their
 * plaintext routes out where it is true. Where such a request stands inside a `try`, the variable itself is asked and not this constant:
 * the bundler then sees that nothing after it can run and leaves the code of the request out of the files, which
 * chat-client-build.test.ts checks.
 */
export const ENCRYPTED_ONLY = process.env.THECORD_ENCRYPTED_ONLY === "1";

/** What a component throws in place of a request that would carry readable words, should one ever be drawn without the device. */
export class ReadableRefusedError extends Error {
  constructor() {
    super("This app sends nothing that is not encrypted on the device");
    this.name = "ReadableRefusedError";
  }
}
