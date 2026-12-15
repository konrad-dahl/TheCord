// The counters of the stored limits (src/lib/stored-limits.ts) are rows of the database, which the in-memory stand-ins of the
// route tests do not have. A test that is not about those limits lets every call through; stored-limits.test.ts and the
// per-action limit tests use the real counter over a stand-in that keeps the rows.
export function noStoredLimits() {
  return {
    takeStoredRate: async () => ({ ok: true as const }),
    storedRateRefusal: async () => null,
  };
}
