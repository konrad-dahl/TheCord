import { NextResponse } from "next/server";

/**
 * The switch on every entry point of the end-to-end encryption work. Off unless the server's environment says
 * `E2EE_ENABLED=true`, so a deploy of the tables and the routes changes nothing a person can see or reach: each route
 * answers 404 `{ error: "Not found" }`, as a path that does not exist does, once the session and the second factor have been checked.
 */
export function e2eeEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.E2EE_ENABLED === "true";
}

/** The 404 a route answers while the flag is off, or null when it is on. */
export function e2eeOff(): NextResponse | null {
  return e2eeEnabled() ? null : NextResponse.json({ error: "Not found" }, { status: 404 });
}
