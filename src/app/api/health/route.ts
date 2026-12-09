import { appAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Whether the sign-in is healthy: the auth mode and whether Clerk's key set is reachable from this process. */
export async function GET() {
  const health = await appAuth.health();
  return Response.json(health, { status: health.ok ? 200 : 503 });
}
