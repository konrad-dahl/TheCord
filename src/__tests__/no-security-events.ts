// The security log (src/lib/security-events.ts) is rows of the database, which the in-memory stand-ins of the route tests do not
// have. A test that is not about the log writes nothing and reads an empty log; security-events.test.ts and the export tests of
// the log use the real module over a stand-in that keeps the rows.
export async function noSecurityEvents() {
  const actual = await import("@/lib/security-events");
  return {
    ...actual,
    recordSecurityEvent: async () => {},
    listSecurityEvents: async () => [],
    purgeSecurityEvents: async () => 0,
  };
}
