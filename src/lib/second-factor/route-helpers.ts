import { NextResponse } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/read-body";
import { MissingKeyError } from "./crypto";
import { secondFactorUnavailable } from "./gate";
import type { CodeResult } from "./store";
import type { User } from "@prisma/client";

/** The shared parts of the routes under /api/user/second-factor. */

export const unauthorized = () => NextResponse.json({ error: "Unauthorized: No valid session" }, { status: 401 });

export async function readBody<T extends z.ZodType>(request: Request, schema: T): Promise<{ ok: true; data: z.infer<T> } | { ok: false; response: NextResponse }> {
  const read = await readJson(request);
  if (!read.ok) return { ok: false, response: read.response };
  const parsed = schema.safeParse(read.data);
  if (!parsed.success) return { ok: false, response: NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request body" }, { status: 400 }) };
  return { ok: true, data: parsed.data };
}

/** What a failed code check answers: 429 with the time the lock ends, 403 for a wrong code, 409 when there is nothing to check against. */
export function codeFailure(result: Exclude<CodeResult, { ok: true }>, now: Date): NextResponse {
  if (result.reason === "locked") {
    const seconds = Math.max(1, Math.ceil((result.retryAt.getTime() - now.getTime()) / 1000));
    return NextResponse.json({ error: "locked", retryAt: result.retryAt.toISOString(), retryAfterSeconds: seconds }, { status: 429, headers: { "Retry-After": String(seconds) } });
  }
  if (result.reason === "none") return NextResponse.json({ error: "no_authenticator" }, { status: 409 });
  return NextResponse.json({ error: "invalid_code" }, { status: 403 });
}

export const codeSchema = z.object({ code: z.string().trim().min(6, "Enter the code").max(32, "That is not a code") });

const clean = (text: string) => text.replace(/[^\p{L}\p{N} ._-]/gu, "").trim();

/** The name an authenticator app shows for the account: the person's own name, never their email address. */
export const accountLabel = (user: Pick<User, "name">): string => clean(user.name ?? "").slice(0, 30) || "account";

export const b64urlField = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/, "Not base64url");

/**
 * Wraps a route handler of the second factor: a process with no application key answers 503 `second_factor_unavailable`
 * and does nothing, where the key is first needed (sealing a secret, hashing a backup code, signing the proof).
 */
export function withKeyCheck<Args extends unknown[]>(handler: (...args: Args) => Promise<Response>): (...args: Args) => Promise<Response> {
  return async (...args) => {
    try {
      return await handler(...args);
    } catch (error) {
      if (error instanceof MissingKeyError) return secondFactorUnavailable();
      throw error;
    }
  };
}
