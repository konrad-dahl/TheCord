import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/read-body";
import { getVerifiedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { currentTermsVersion } from "@/lib/terms";
import { acceptTermsSchema } from "@/lib/validations/terms";
import { guardMutation } from "@/lib/same-origin";

/**
 * POST /api/user/terms
 * Records that the signed-in person accepted the terms and the privacy policy and confirmed they are at least 13:
 * the version and the time go on the user row. This is one of the routes the terms gate leaves open (it is how a
 * person gets through it), so it reads the user with getVerifiedUser (the second factor still applies, and comes first).
 *
 * Body: { version, terms: true, age: true }
 * 400 when either tick is missing, 409 when the version is not the current one (the person saw an older text and
 * reloads to see the current one), 401 without a session.
 */
export const POST = guardMutation(async function POST(request: NextRequest) {
  const { user, refusal } = await getVerifiedUser(request.headers);
  if (refusal) return refusal;

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let input;
  try {
    const read = await readJson(request);
    if (!read.ok) return read.response;
    input = acceptTermsSchema.parse(read.data);
  } catch (error) {
    const issues = (error as { issues?: { message: string }[] }).issues;
    return NextResponse.json({ error: issues?.[0]?.message ?? "Invalid request body" }, { status: 400 });
  }

  const version = currentTermsVersion();
  if (input.version !== version) {
    return NextResponse.json(
      { error: "The terms have changed. Reload to read the current version.", version },
      { status: 409 },
    );
  }

  try {
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { termsVersion: version, termsAcceptedAt: new Date() },
      select: { termsVersion: true, termsAcceptedAt: true },
    });
    return NextResponse.json(updated);
  } catch (error) {
    console.error("Terms acceptance error:", error);
    return NextResponse.json({ error: "Failed to record acceptance" }, { status: 500 });
  }
});
