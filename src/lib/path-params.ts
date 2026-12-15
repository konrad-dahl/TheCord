import { NextResponse } from "next/server";
import { isStorableText } from "@/lib/read-body";

type RouteParams = Record<string, string | string[] | undefined>;

/** Whether every segment of the address is text the database can look up: no NUL byte (Postgres 22021), no lone surrogate. */
export function hasStorableParams(params: RouteParams): boolean {
  return Object.values(params).every((value) =>
    (Array.isArray(value) ? value : [value ?? ""]).every(isStorableText),
  );
}

/**
 * Wraps a route handler that has dynamic segments. An address whose id holds a character the database refuses answers
 * 404 `{ error }`, as an id that names nothing does, and the handler (its auth, its lookups) is never reached. Every
 * handler under a `[param]` folder is exported through this, so the check lives in one place.
 */
export function withStorableParams<Req extends Request, Ctx extends { params: Promise<RouteParams> }>(
  handler: (request: Req, context: Ctx) => Promise<Response>,
): (request: Req, context: Ctx) => Promise<Response> {
  return async (request, context) => {
    if (!hasStorableParams(await context.params)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return handler(request, context);
  };
}
