/**
 * True in the chat client's own bundle (scripts/build-chat-client.mjs writes it in when it builds), false everywhere else. That client
 * is served only where end-to-end encryption is on, so nothing it is told while it runs may send it back to readable text: this is a
 * fact of the signed build, and no answer of the server is asked for it. The components it shares with the Next pages read it where the
 * two differ.
 */
export const ENCRYPTED_ONLY = process.env.THECORD_ENCRYPTED_ONLY === "1";
