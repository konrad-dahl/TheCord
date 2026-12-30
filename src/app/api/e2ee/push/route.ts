import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { getAcceptedUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJson } from "@/lib/read-body";
import { guardMutation } from "@/lib/same-origin";
import { e2eeOff } from "@/lib/e2ee-server/flag";
import { MAX_PUSH_SUBSCRIPTIONS, PUSH_WRITE_RATE } from "@/lib/e2ee-server/limits";
import { pushSubscriptionSchema, pushUnsubscribeSchema } from "@/lib/e2ee-server/schemas";
import { isPushEndpoint, vapidConfig } from "@/lib/e2ee-server/webpush";
import { invalid, limited, refuse, serverError, unauthorized } from "@/lib/e2ee-server/access";

/**
 * GET /api/e2ee/push — `{ publicKey }`: the VAPID key a browser subscribes with, or null while the server has none (nothing is
 * sent then, and the settings page offers no button).
 */
export async function GET() {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    return NextResponse.json({ publicKey: vapidConfig()?.publicKey ?? null });
  } catch (error) {
    return serverError("GET /api/e2ee/push", error);
  }
}

/**
 * PUT /api/e2ee/push { endpoint, keys: { p256dh, auth }, language }
 * Keeps this browser's push subscription for the caller, so a message in an encrypted group they are named in reaches them with
 * TheCord closed. The same endpoint again replaces the row (and moves it to the caller if another person had it on this browser).
 * At most ten browsers a person have one; the oldest goes. 400 for an endpoint that is not an https address of a known push service (PUSH_SERVICES).
 */
export const PUT = guardMutation(async function PUT(req: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    if (!vapidConfig()) return refuse("Push is not set up", 409);
    const slow = limited("push", user.id, PUSH_WRITE_RATE);
    if (slow) return slow;

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = pushSubscriptionSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);
    const { endpoint, keys, language } = parsed.data;
    if (!isPushEndpoint(endpoint)) return refuse("Not a push endpoint", 400);

    await prisma.pushSubscription.upsert({
      where: { endpoint },
      create: { userId: user.id, endpoint, p256dh: keys.p256dh, auth: keys.auth, language },
      update: { userId: user.id, p256dh: keys.p256dh, auth: keys.auth, language },
    });
    const mine = await prisma.pushSubscription.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
    const surplus = mine.slice(0, Math.max(0, mine.length - MAX_PUSH_SUBSCRIPTIONS));
    if (surplus.length > 0) await prisma.pushSubscription.deleteMany({ where: { id: { in: surplus.map((s) => s.id) } } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return serverError("PUT /api/e2ee/push", error);
  }
});

/** DELETE /api/e2ee/push { endpoint } — Forgets this browser's subscription (only the caller's own). */
export const DELETE = guardMutation(async function DELETE(req: NextRequest) {
  try {
    const { user, refusal } = await getAcceptedUser(await headers());
    if (refusal) return refusal;
    if (!user) return unauthorized();
    const off = e2eeOff();
    if (off) return off;
    const slow = limited("push", user.id, PUSH_WRITE_RATE);
    if (slow) return slow;

    const read = await readJson(req);
    if (!read.ok) return read.response;
    const parsed = pushUnsubscribeSchema.safeParse(read.data);
    if (!parsed.success) return invalid(parsed.error);
    await prisma.pushSubscription.deleteMany({ where: { userId: user.id, endpoint: parsed.data.endpoint } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return serverError("DELETE /api/e2ee/push", error);
  }
});
