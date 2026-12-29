import { isHealthy } from "@/lib/health";

export const dynamic = "force-dynamic";

/**
 * Whether the app is up: `{ "status": "up" }` with 200, or `{ "status": "down" }` with 503, and nothing else. It does not
 * say how sign-in is set up or why it is down, to whoever asks. Sign-in and the database are checked at most once in 30 seconds (src/lib/health.ts).
 */
export async function GET() {
  const up = await isHealthy();
  return Response.json({ status: up ? "up" : "down" }, { status: up ? 200 : 503 });
}
