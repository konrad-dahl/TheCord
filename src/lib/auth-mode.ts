/**
 * Which login the app runs.
 *
 * "clerk" is the login (through the shared Clerk kit, see src/lib/auth.ts). "demo" runs on the app's own demo
 * users (the demo_user cookie that getAuthenticatedUser reads) and calls no outside service. The kit reads the
 * same variable on the server, so one NEXT_PUBLIC_AUTH_MODE=demo switches both; a production process refuses
 * demo mode unless AUTH_DEMO_IN_PRODUCTION=yes is set too. The preview verb sets them for `preview --demo`.
 */
export const isDemoAuth = process.env.NEXT_PUBLIC_AUTH_MODE === "demo";

/**
 * The invented users that prisma/preview-seed.sql creates. The first is the default when no cookie is set. Frida
 * belongs to no server and has accepted no terms, and Eun accepted an older version: both show the acceptance screen.
 */
export const DEMO_USERS = ["dev", "alice", "bob", "carla", "dmitri", "eun", "frida"] as const;

/** The value of the demo_user cookie that shows the app to a visitor who is not signed in. */
export const DEMO_SIGNED_OUT = "signed-out";
