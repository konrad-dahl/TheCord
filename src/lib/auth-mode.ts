/**
 * Which login the app runs.
 *
 * "clerk" is the login (through the shared Clerk kit, see src/lib/auth.ts). "demo" runs on the app's own demo
 * users (the demo_user cookie that getAuthenticatedUser reads) and calls no outside service. The kit reads the
 * same variable on the server, so one NEXT_PUBLIC_AUTH_MODE=demo switches both. The demo login does not exist in a
 * production build: `process.env.NODE_ENV !== "production"` is replaced by the bundler with a constant, so the cookie
 * resolver (src/lib/auth.ts), the /demo routes and the header switcher are removed from the output, and a production
 * process has no demo users whatever it is told. It runs in `next dev` and under the tests.
 */
export const isDemoAuth = process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_AUTH_MODE === "demo";

/** The value of the demo_user cookie that shows the app to a visitor who is not signed in. */
export const DEMO_SIGNED_OUT = "signed-out";
