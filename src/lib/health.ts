import { appAuth } from "@/lib/auth";

/** How long the answer of one check is kept. A health check that asks Clerk on every request would be a way to make us call Clerk. */
export const HEALTH_CACHE_MS = 30_000;

let last: { at: number; up: boolean } | null = null;
let running: Promise<boolean> | null = null;

/**
 * Whether sign-in works: the auth mode is configured and, with Clerk, its host answers. The answer is kept for
 * HEALTH_CACHE_MS, and requests that arrive while a check is running share it, so Clerk is asked at most once in that
 * time however often this is called. A check that fails or throws is a down, and is kept the same way.
 */
export function isHealthy(now: number = Date.now()): Promise<boolean> {
  if (last && now - last.at < HEALTH_CACHE_MS) return Promise.resolve(last.up);
  running ??= appAuth
    .health()
    .then((health) => health.ok)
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
