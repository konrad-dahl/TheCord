/**
 * The `limit` of a list request: absent means `fallback`, a whole number from 1 up is taken (and held to `max`), and
 * anything else (`abc`, `-5`, `0`, `1.5`) is refused, so a bad value never reaches the database as `NaN`.
 */
export function parseLimit(
  raw: string | null,
  fallback: number,
  max: number,
): { ok: true; limit: number } | { ok: false; error: string } {
  if (raw === null || raw === "") return { ok: true, limit: Math.min(fallback, max) };
  if (!/^\d{1,9}$/.test(raw) || Number(raw) < 1) return { ok: false, error: "limit must be a whole number of 1 or more" };
  return { ok: true, limit: Math.min(Number(raw), max) };
}
