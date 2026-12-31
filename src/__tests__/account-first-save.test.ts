// @vitest-environment node
// A signed-in visitor who only reads leaves no row; the row is written at the first thing they save, which is starting to
// set up the second factor. The kit's mapping runs for real over this app's store, and the routes are the real ones.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_AUTH_MODE = "clerk";
  return { userId: "user_new" as string | null };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ set: () => {} }) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: world.userId, sessionId: "sess_1", sessionClaims: {} }) }));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({ createNodeAuth: () => ({ authenticate: async () => null }) }));
vi.mock("@konrad-dahl/clerk-kit/next", async () => {
  const core = await import("@konrad-dahl/clerk-kit/core");
  return {
    createClerkAuth: (options: { store: Parameters<typeof core.resolveAppUser>[2] }) => ({
      getAppUser: async () => {
        if (!world.userId) return null;
        const profile = async () => ({ email: "new@example.test", emailVerified: true, name: "Nina" });
        const result = await core.resolveAppUser(world.userId, profile, options.store, async () => false);
        return result.kind === "user" ? result.user : null;
      },
    }),
  };
});
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fake-second-factor-db")).fakeSecondFactorDb() }));

import { prisma } from "@/lib/prisma";
import { emailOf } from "@/lib/address";
import { getAcceptedUser, getAuthenticatedUser, getVerifiedUser } from "@/lib/auth";
import { resetSessionSync } from "@/lib/session-sync";
import { setClerkApi } from "@/lib/clerk-api";
import { POST as SETUP } from "@/app/api/user/second-factor/totp/setup/route";
import { POST as PASSKEY_OPTIONS } from "@/app/api/user/second-factor/passkeys/register/options/route";
import { POST as VERIFY } from "@/app/api/user/second-factor/verify/route";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = prisma as any;
const headers = () => new Headers({ "x-tc-browser": "a".repeat(32), "user-agent": "Mozilla/5.0 Firefox/130.0" });
const post = (handler: (request: NextRequest) => Promise<Response>) =>
  handler(new NextRequest("http://localhost:3000/api/user/second-factor", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
/** Every row in every table. */
const rows = () => Object.fromEntries(Object.entries(db).flatMap(([name, table]) => (typeof table === "function" ? [] : [[name, (table as { rows: unknown[] }).rows.length]])));
const NOTHING = { twoFactor: 0, twoFactorBackupCode: 0, passkey: 0, webauthnChallenge: 0, securityEvent: 0, user: 0, suspensionAfterDeletion: 0 };

beforeEach(() => {
  vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 7).toString("base64"));
  for (const table of Object.values(db)) if (typeof table === "object") (table as { rows: unknown[] }).rows = [];
  world.userId = "user_new";
  resetSessionSync();
  setClerkApi({ getUser: async () => ({ status: "unavailable" }), getSession: async () => ({ status: "active" }) });
});

describe("a signed-in person who only reads", () => {
  it("is signed in to the pages and leaves no row in any table", async () => {
    for (let visit = 0; visit < 3; visit++) {
      expect(await getAuthenticatedUser(headers())).toMatchObject({ clerkId: "user_new", email: "new@example.test", name: "Nina", termsVersion: null });
    }
    expect(rows()).toEqual(NOTHING);
  });

  it("is asked for the second factor by every gated route, and still leaves no row", async () => {
    for (const gate of [getAcceptedUser, getVerifiedUser]) {
      const { user, refusal } = await gate(headers());
      expect(user).toBeNull();
      expect(await refusal!.json()).toEqual({ error: "second_factor_required", step: "enrol" });
    }
    expect((await post(VERIFY)).status).toBe(409);
    expect(rows()).toEqual(NOTHING);
  });
});

describe("the first thing they save", () => {
  it("writes the row once, when the authenticator set-up starts", async () => {
    expect((await post(SETUP)).status).toBe(200);
    expect(rows()).toEqual({ ...NOTHING, user: 1, twoFactor: 1 });
    const [row] = db.user.rows;
    expect(row).toMatchObject({ clerkId: "user_new", name: "Nina" });
    expect(JSON.stringify(row)).not.toContain("new@example.test");
    expect(emailOf(row as never)).toBe("new@example.test");
    expect(db.twoFactor.rows[0].userId).toBe(row.id);
    // The next request is that row's, and no second one is made
    expect((await getAuthenticatedUser(headers()))?.id).toBe(row.id);
    expect((await post(SETUP)).status).toBe(200);
    expect(db.user.rows).toHaveLength(1);
  });

  it("writes the row when a passkey's set-up starts", async () => {
    expect((await post(PASSKEY_OPTIONS)).status).toBe(200);
    expect(rows()).toMatchObject({ user: 1, webauthnChallenge: 1 });
    expect(db.webauthnChallenge.rows[0].userId).toBe(db.user.rows[0].id);
  });
});
