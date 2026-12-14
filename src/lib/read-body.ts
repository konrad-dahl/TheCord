import type { ZodType } from "zod";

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
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  return { ok: true, data: parsed.data };
}
