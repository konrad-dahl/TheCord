// The in-memory voice database (src/__tests__/fake-voice-db.ts) wraps its functions in vi.fn. Outside a test run that is the function.
export const vi = { fn: <T>(work: T): T => work };
