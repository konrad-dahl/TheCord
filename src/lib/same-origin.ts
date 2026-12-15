import { NextResponse } from "next/server";

/**
 * The guard on every route that changes something (POST, PUT, PATCH, DELETE). The session is a cookie, which a browser
 * sends with a request from any page, so a page on another site could otherwise post to these routes as the signed-in
 * person. A request is refused with 403 `{ error }`, before the handler runs, unless:
 *
 *  - its `Origin` is one of `AUTH_ALLOWED_ORIGINS` (the same list a session token is checked against). A request with
 *    no `Origin`, or `Origin: null`, is refused: a browser always sends one on these methods. With the list empty
 *    (development, a demo-only deployment) the `Origin` must be the host the request was made to, the check Next makes
 *    for its own server actions;
 *  - its `Sec-Fetch-Site` is not `cross-site`;
 *  - when it carries a body, `Content-Type` is `application/json`. A body is declared by `Content-Length` over 0, by
 *    `Transfer-Encoding`, or by any `Content-Type` at all. The upload routes take the file itself as the body, in
 *    whatever type, so they ask for the first two checks only (`{ upload: true }`).
 *
 * Every mutating export under src/app/api goes through `guardMutation`; `same-origin.test.ts` fails on one that does not.
 */

/** Marks a handler that `guardMutation` made, so a test can tell it from one that was never wrapped. */
export const GUARDED = Symbol.for("thecord.guardedMutation");

export const MUTATING_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;

const forbidden = (error: string) => NextResponse.json({ error }, { status: 403 });

/** `AUTH_ALLOWED_ORIGINS` as origins: trimmed, lower case, with no trailing slash. */
export function allowedOrigins(env: Record<string, string | undefined> = process.env): string[] {
  return (env.AUTH_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, "").toLowerCase())
    .filter(Boolean);
}

function originAllowed(request: Request, origin: string): boolean {
  const allowed = allowedOrigins();
  const given = origin.trim().toLowerCase();
  if (allowed.length > 0) return allowed.includes(given);
  let host: string;
  try {
    host = new URL(given).host;
  } catch {
    return false;
  }
  const own = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host).split(",")[0].trim();
  return host === own.toLowerCase();
}

function isJson(contentType: string): boolean {
  return contentType.split(";")[0].trim().toLowerCase() === "application/json";
}

function declaresBody(headers: Headers): boolean {
  const length = headers.get("content-length");
  if (length !== null && Number(length) !== 0) return true;
  return headers.has("transfer-encoding") || headers.has("content-type");
}

/** The 403 answer for a request that fails the guard, or null when it passes. */
export function refuseCrossOrigin(request: Request, options: { upload?: boolean } = {}): NextResponse | null {
  const origin = request.headers.get("origin");
  if (origin === null || origin === "null" || !originAllowed(request, origin)) {
    return forbidden("Cross-origin request refused");
  }
  if (request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site") {
    return forbidden("Cross-site request refused");
  }
  if (!options.upload && declaresBody(request.headers) && !isJson(request.headers.get("content-type") ?? "")) {
    return forbidden("The request body must be application/json");
  }
  return null;
}

/** Wraps a POST, PUT, PATCH or DELETE handler in the guard above. Put it outermost, so a refusal comes before anything else runs. */
export function guardMutation<Req extends Request, Args extends unknown[]>(
  handler: (request: Req, ...rest: Args) => Promise<Response>,
  options: { upload?: boolean } = {},
): (request: Req, ...rest: Args) => Promise<Response> {
  const guarded = async (request: Req, ...rest: Args) => refuseCrossOrigin(request, options) ?? handler(request, ...rest);
  return Object.assign(guarded, { [GUARDED]: true });
}

/** Whether a route export was made by `guardMutation`. */
export function isGuarded(handler: unknown): boolean {
  return typeof handler === "function" && (handler as { [GUARDED]?: boolean })[GUARDED] === true;
}
