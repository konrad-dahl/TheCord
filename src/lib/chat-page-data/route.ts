import { NextResponse } from "next/server";
import type { Account } from "@/lib/address";
import { MissingKeyError } from "@/lib/second-factor/crypto";
import { secondFactorUnavailable } from "@/lib/second-factor/gate";
import type { Lang } from "@/i18n/dictionary";
import { loadGate } from "./me";

/** The language a screen's texts (the newest message's time, a redirect's address) are in: `?lang=en`, otherwise Swedish, as the site is. */
export function langOf(request: Request): Lang {
  return new URL(request.url).searchParams.get("lang") === "en" ? "en" : "sv";
}

/** The answer of a person who is not signed in: 401, the same body as the other routes give. The client sends them to /chat-start?to=<path>. */
export const unauthorized = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 });

/**
 * One screen's answer for a signed-in person: the second factor and the terms are checked first, in the order the pages check
 * them, and stand in the answer as `kind` when not passed (no data of the screen is read then); otherwise the screen's loader runs.
 * The status is 200 for every `kind`: what a page did with a redirect or a missing address is a field of the answer.
 */
export async function answerScreen(user: Account, headers: Headers, load: () => Promise<unknown>): Promise<NextResponse> {
  try {
    const gate = await loadGate(user, headers);
    return NextResponse.json(gate ?? (await load()));
  } catch (error) {
    if (error instanceof MissingKeyError) return secondFactorUnavailable();
    console.error("GET /api/chat error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
