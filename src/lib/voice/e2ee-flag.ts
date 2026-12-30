/**
 * The temporary switch on end-to-end encrypted voice. Off unless the server's environment says `VOICE_E2EE_ENABLED=true`:
 * voice then behaves as it did without any of it. On, a person joins only with a device that is in the server's encryption
 * group, private voice channels are refused, a participant who publishes a track that is not encrypted is removed from the
 * room, and the speaking signal is ignored. It goes away once every client encrypts its calls.
 */
export function voiceE2eeEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.VOICE_E2EE_ENABLED === "true";
}
