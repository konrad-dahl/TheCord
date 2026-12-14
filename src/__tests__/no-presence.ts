// A stand-in for lib/realtime/presence in the tests that open the stream for another reason: the connection counts
// for no one, and the first frames are the ones the test is about. Presence has its own tests (presence.test.ts,
// presence-typing-api.test.ts).
export function noPresence() {
  return {
    memberUserIds: async () => [] as string[],
    presence: { connect: () => {}, disconnect: () => {}, snapshot: () => [] },
  };
}
