import { appAuth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

/** How long the answer of one check is kept. A health check that asks Clerk on every request would be a way to make us call Clerk. */
export const HEALTH_CACHE_MS = 30_000;

/** A database that has not answered by now is down: a query to one that hangs would otherwise hold the health check with it. */
export const DATABASE_TIMEOUT_MS = 3_000;

let last: { at: number; up: boolean } | null = null;
let running: Promise<boolean> | null = null;

async function databaseAnswers(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The database did not answer in time")), DATABASE_TIMEOUT_MS);
  });
  try {
    await Promise.race([prisma.$queryRaw`SELECT 1`, deadline]);
    return true;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether the app can serve: the auth mode is configured and, with Clerk, its host answers, and the database answers a
 * query. The answer is kept for HEALTH_CACHE_MS, and requests that arrive while a check is running share it, so Clerk and
 * the database are asked at most once in that time however often this is called. A check that fails or throws is a down,
 * and is kept the same way.
 */
export function isHealthy(now: number = Date.now()): Promise<boolean> {
  if (last && now - last.at < HEALTH_CACHE_MS) return Promise.resolve(last.up);
  running ??= Promise.all([appAuth.health().then((health) => health.ok), databaseAnswers()])
    .then(([signIn, database]) => signIn && database)
    .catch(() => false)
    .then((up) => {
      last = { at: now, up };
      return up;
    })
    .finally(() => {
      running = null;
    });
  return running;
}

/** Forget the kept answer: for tests. */
export function resetHealth(): void {
  last = null;
  running = null;
}
