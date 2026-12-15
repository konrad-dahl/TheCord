import { NextResponse } from "next/server";
import type { ZodType } from "zod";

/**
 * Whether a string is text the database can store: Postgres refuses a NUL byte (22021), and a lone surrogate (half of an
 * emoji, as `"\ud83d"` in JSON) is not valid UTF-8 at all.
 */
export function isStorableText(text: string): boolean {
  return !text.includes("\u0000") && text.isWellFormed();
}

/** Every string a parsed JSON value holds, keys included, checked with an explicit stack: nesting depth cannot overflow it. */
function holdsOnlyStorableText(value: unknown): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const item = stack.pop();
    if (typeof item === "string") {
      if (!isStorableText(item)) return false;
    } else if (Array.isArray(item)) {
      stack.push(...item);
    } else if (item !== null && typeof item === "object") {
      for (const [key, inner] of Object.entries(item)) {
        if (!isStorableText(key)) return false;
        stack.push(inner);
      }
    }
  }
  return true;
}

const refuse = (error: string) => NextResponse.json({ error }, { status: 400 });

/**
 * The JSON body of a request, for every route that takes one. A body that is not JSON, and a body with a string the
 * database would refuse (a NUL byte, a lone surrogate), answer 400 with `{ error }` instead of reaching a route as an
 * exception. Hand `response` back to the caller as it is.
 */
export async function readJson(request: Request): Promise<{ ok: true; data: unknown } | { ok: false; kind: "invalid" | "unstorable"; response: NextResponse }> {
  let data: unknown;
  try {
    data = JSON.parse(await request.text());
  } catch {
    return { ok: false, kind: "invalid", response: refuse("Invalid JSON in the request body") };
  }
  if (!holdsOnlyStorableText(data)) {
    return { ok: false, kind: "unstorable", response: refuse("The request holds a character that cannot be stored") };
  }
  return { ok: true, data };
}

/**
 * The JSON body of a request that may have none: a route whose body is optional (a kick, an unban, a lifted timeout takes
 * a reason if it is given). An empty body is `{}`; a body that is not JSON, or does not fit the schema, is refused with
 * the schema's first message.
 */
export async function readOptionalBody<T>(
  request: Request,
  schema: ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  let raw: unknown = {};
  try {
    const text = await request.text();
    if (text.trim() !== "") raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "Invalid request body" };
  }
  if (!holdsOnlyStorableText(raw)) return { ok: false, error: "The request holds a character that cannot be stored" };
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  return { ok: true, data: parsed.data };
}
