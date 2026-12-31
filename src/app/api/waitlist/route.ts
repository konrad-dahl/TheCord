import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { isBetaClosed, WAITLIST_BUCKET, WAITLIST_CONSENT_VERSION, WAITLIST_RATE, callerKey } from "@/lib/beta";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { callerRateRefusal } from "@/lib/stored-limits";
import { waitlistSchema } from "@/lib/validations/waitlist";

/**
 * POST /api/waitlist
 * The newsletter sign-up of the closed beta (BETA_CLOSED, src/lib/beta.ts): `{ email, lang: "sv" | "en", consent: true }`. It is
 * open to anyone, signed in or not, so it is the one route under /api that reads no session. It sends no mail and sets no
 * cookie (the proxy sets none on it either), and stores one WaitlistSignup row: the address in lower case, the language, the
 * time and the version of the consent line. A repeat of an address answers the same 200 `{ ok: true }` and changes nothing, so
 * the answer says nothing about who has signed up. Each caller may sign up WAITLIST_RATE.max times an hour, counted in the
 * database (CallerRateCounter) under a hash of the caller's address (429 past that). A request whose hidden `website` field holds anything is
 * answered the same 200 and stored nowhere. A bad address or a missing consent is 400. While the beta is open there is nothing to hear
 * about, so no address is taken: 410 `beta_open`. The ones given before stay until their message has been sent (the privacy policy).
 */
export const POST = guardMutation(async function POST(req: NextRequest) {
  try {
    if (!isBetaClosed()) return NextResponse.json({ error: "beta_open" }, { status: 410 });
    const slow = await callerRateRefusal(WAITLIST_BUCKET, callerKey(await headers()), WAITLIST_RATE);
    if (slow) return slow;

    const read = await readJson(req);
    if (!read.ok) return read.response;

    // The honeypot: whoever filled in the field no person sees gets the answer a real sign-up gets, and nothing is stored
    const body = read.data;
    if (typeof body === "object" && body !== null && "website" in body && body.website !== undefined && body.website !== "" && body.website !== null) {
      return NextResponse.json({ ok: true });
    }

    const validation = waitlistSchema.safeParse(body);
    if (!validation.success) return NextResponse.json({ error: validation.error.issues[0].message }, { status: 400 });
    const { email, lang } = validation.data;

    // One row per address: a repeat is not an error and does not touch the first. The insert is one ON CONFLICT DO
    // NOTHING statement: an upsert with an empty update looks first and inserts after, and the second of two sign-ups
    // then fails on the unique index.
    await prisma.waitlistSignup.createMany({
      data: [{ email, lang, consentVersion: WAITLIST_CONSENT_VERSION }],
      skipDuplicates: true,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("POST /api/waitlist error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
});
