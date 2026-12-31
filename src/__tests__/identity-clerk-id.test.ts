// @vitest-environment node
// An account belongs to its Clerk user id and not to an email address. The kit's own mapping runs for real over this app's
// store and over an in-memory table that holds the two unique indexes (the Clerk id, and the address among live rows); the
// session and Clerk's Backend API are fakes. Every case is about who gets which row.
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClerkUserAnswer, ClerkUserState } from "@/lib/clerk-api";

interface Row {
  id: string;
  clerkId: string;
  sealedEmail: string;
  emailHash: string | null;
  name: string | null;
  orphanedAt: Date | null;
  securityState: unknown;
  termsVersion: string | null;
  termsAcceptedAt: Date | null;
}

// The setup file puts the tests on the demo login; this suite is about the Clerk login and says so before anything is imported
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_AUTH_MODE = "clerk";
  process.env.TWO_FACTOR_KEY = Buffer.alloc(32, 5).toString("base64");
});

const world = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  events: [] as Array<Record<string, unknown>>,
  sessionId: "sess_1" as string | null,
  userId: "user_b" as string | null,
  /** What Clerk's Backend API says per Clerk user id; a missing id is a 404. */
  clerk: new Map<string, Record<string, unknown>>(),
  getUserCalls: 0,
  /** The HTTP status Clerk refuses the profile with, when it does. */
  profileError: null as number | null,
  next: 1,
}));

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: world.userId, sessionId: world.sessionId }),
}));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({ createNodeAuth: () => ({ authenticate: async () => null }) }));
// The kit's mapping is the real one (resolveAppUser); only the Clerk calls under it are the fake's
vi.mock("@konrad-dahl/clerk-kit/next", async () => {
  const core = await import("@konrad-dahl/clerk-kit/core");
  return {
    createClerkAuth: (options: { store: Parameters<typeof core.resolveAppUser>[2] }) => ({
      getAppUser: async () => {
        if (!world.userId) return null;
        const profile = world.clerk.get(world.userId);
        const result = await core.resolveAppUser(
          world.userId,
          async () => {
            if (world.profileError) throw Object.assign(new Error("Clerk"), { clerkError: true, status: world.profileError });
            return {
              email: (profile?.email as string | null) ?? null,
              emailVerified: profile?.emailVerified === true,
              name: (profile?.name as string | null) ?? null,
            };
          },
          options.store,
          async (clerkId) => world.clerk.has(clerkId),
        );
        return result.kind === "user" ? result.user : null;
      },
    }),
  };
});

vi.mock("@/lib/prisma", () => {
  const conflict = () => new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "5" });
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, want]) => {
      if (key === "OR") return (want as Array<Record<string, unknown>>).some((one) => matches(row, one));
      if (key === "emailHash") return (want as { in: unknown[] }).in.includes(row.emailHash);
      if (key === "sealedEmail") return String(row.sealedEmail).toLowerCase() === (want as { equals: string }).equals.toLowerCase();
      return row[key] === want;
    });
  const checkUnique = (row: Record<string, unknown>, ignore?: Record<string, unknown>) => {
    for (const other of world.rows) {
      if (other === ignore || other === row) continue;
      if (other.clerkId === row.clerkId) throw conflict();
      if (other.orphanedAt === null && row.orphanedAt === null && row.emailHash != null && other.emailHash === row.emailHash) throw conflict();
    }
  };
  const user = {
    findUnique: async ({ where }: { where: Record<string, unknown> }) => world.rows.find((row) => matches(row, where)) ?? null,
    findFirst: async ({ where }: { where: Record<string, unknown> }) => world.rows.find((row) => matches(row, where)) ?? null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: `u${world.next++}`, name: null, orphanedAt: null, securityState: null, termsVersion: null, termsAcceptedAt: null, ...data };
      checkUnique(row);
      world.rows.push(row);
      return row;
    },
    update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const row = world.rows.find((entry) => matches(entry, where));
      if (!row) throw new Error("no such row");
      const next = { ...row, ...data };
      checkUnique(next, row);
      Object.assign(row, data);
      return row;
    },
  };
  const securityEvent = {
    create: async ({ data }: { data: Record<string, unknown> }) => void world.events.push(data),
    findFirst: async ({ where }: { where: Record<string, unknown> }) => world.events.find((event) => matches(event, where)) ?? null,
  };
  // Nobody here deleted a suspended account
  const suspensionAfterDeletion = { findFirst: async () => null };
  const db = { user, securityEvent, suspensionAfterDeletion, $transaction: async (fn: (tx: unknown) => unknown) => fn(db) };
  return { prisma: db };
});

import { getAuthenticatedUser } from "@/lib/auth";
import { emailOf, sealedColumns } from "@/lib/address";
import { resetSessionSync } from "@/lib/session-sync";
import { setClerkApi } from "@/lib/clerk-api";
import { isSiteOwner } from "@/lib/site-owner";

const headers = (browser = "a".repeat(32)) => new Headers({ "x-tc-browser": browser, "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/130.0" });

/** Clerk's side: a user with a verified primary address, unless said otherwise. */
function clerkUser(id: string, over: Partial<ClerkUserState> = {}) {
  world.clerk.set(id, {
    id,
    banned: false,
    email: `${id}@example.test`,
    emailVerified: true,
    name: id,
    secondFactor: false,
    backupCodes: false,
    passkeys: [],
    ...over,
  });
}

/** A row as the app writes it; `plain` is one from before addresses were sealed. */
const seed = ({ email, plain = false, ...over }: Partial<Row> & { id: string; clerkId: string; email: string; plain?: boolean }): Row => {
  const row: Row = { ...(plain ? { sealedEmail: email, emailHash: null } : sealedColumns(over.id, email)), name: null, orphanedAt: null, securityState: null, termsVersion: null, termsAcceptedAt: null, ...over };
  world.rows.push(row as unknown as Record<string, unknown>);
  return row;
};

beforeEach(() => {
  world.rows.length = 0;
  world.events.length = 0;
  world.clerk.clear();
  world.getUserCalls = 0;
  world.profileError = null;
  world.next = 1;
  world.sessionId = "sess_1";
  world.userId = "user_b";
  resetSessionSync();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  setClerkApi({
    getUser: async (id): Promise<ClerkUserAnswer> => {
      world.getUserCalls++;
      const found = world.clerk.get(id);
      return found ? { status: "found", user: found as unknown as ClerkUserState } : { status: "gone" };
    },
    getSession: async () => ({ status: "active" }),
  });
});

describe("a recycled email address", () => {
  it("treats the new Clerk user as a new person and flags the old row orphaned, never re-linking it", async () => {
    // Alice's Clerk user is deleted at Clerk; the address is later registered by Bea, a different person
    const alice = seed({ id: "alice-row", clerkId: "user_a", email: "shared@example.test", name: "Alice", termsVersion: "2026-12-01", termsAcceptedAt: new Date() });
    clerkUser("user_b", { email: "shared@example.test", name: "Bea" });

    const bea = await getAuthenticatedUser(headers());

    expect(bea?.id).not.toBe("alice-row");
    expect(bea?.clerkId).toBe("user_b");
    expect(bea?.email).toBe("shared@example.test");
    // What Alice had is not Bea's: no terms acceptance, not her name
    expect(bea?.termsVersion).toBeNull();
    // Alice's row is kept with its data, flagged, and still names her Clerk user: nothing moved
    expect(alice.orphanedAt).toBeInstanceOf(Date);
    expect(alice.clerkId).toBe("user_a");
    expect(alice.termsVersion).toBe("2026-12-01");
    // Bea has saved nothing, so she has no row: no live one holds the address
    expect(world.rows).toHaveLength(1);
  });

  it("keeps working for Bea afterwards, and an orphaned row is found by nobody's address again", async () => {
    seed({ id: "alice-row", clerkId: "user_a", email: "shared@example.test" });
    clerkUser("user_b", { email: "shared@example.test" });
    await getAuthenticatedUser(headers());
    resetSessionSync();
    const second = await getAuthenticatedUser(headers());
    expect(second).toMatchObject({ clerkId: "user_b", email: "shared@example.test" });
    expect(second?.id).not.toBe("alice-row");
    expect(world.rows).toHaveLength(1);
  });

  it("refuses the new Clerk user while the old one still exists at Clerk, and changes no row", async () => {
    const alice = seed({ id: "alice-row", clerkId: "user_a", email: "shared@example.test" });
    clerkUser("user_a", { email: "shared@example.test" });
    clerkUser("user_b", { email: "shared@example.test" });
    expect(await getAuthenticatedUser(headers())).toBeNull();
    expect(alice.orphanedAt).toBeNull();
    expect(world.rows).toHaveLength(1);
  });

  it("lets the person with an account from before Clerk claim it once with a verified address", async () => {
    const old = seed({ id: "old-row", clerkId: "azure-1234", email: "early@example.test", name: "Early" });
    clerkUser("user_b", { email: "early@example.test", name: "Early" });
    const user = await getAuthenticatedUser(headers());
    expect(user?.id).toBe("old-row");
    expect(old.clerkId).toBe("user_b");
    expect(old.orphanedAt).toBeNull();
  });

  it("does not take an unverified address for anything: no row is found, linked or made", async () => {
    seed({ id: "alice-row", clerkId: "user_a", email: "shared@example.test" });
    clerkUser("user_b", { email: "shared@example.test", emailVerified: false });
    expect(await getAuthenticatedUser(headers())).toBeNull();
    expect(world.rows).toHaveLength(1);
    expect(world.rows[0].orphanedAt).toBeNull();
  });
});

describe("the address in the table", () => {
  it("finds an account from before addresses were sealed, in any case of its letters", async () => {
    seed({ id: "old-row", clerkId: "azure-1234", email: "Early@Example.test", plain: true });
    clerkUser("user_b", { email: "early@example.test" });
    expect((await getAuthenticatedUser(headers()))?.id).toBe("old-row");
  });

  it("is written sealed when Clerk reports a new one, and reads back", async () => {
    const row = seed({ id: "row", clerkId: "user_b", email: "old@example.test", plain: true });
    clerkUser("user_b", { email: "new@example.test" });
    await getAuthenticatedUser(headers());
    expect(JSON.stringify(row)).not.toContain("@");
    expect(emailOf(row as never)).toBe("new@example.test");
  });
});

describe("a session token that outlives its account", () => {
  it("is nobody's once Clerk says the user is gone, and makes no row", async () => {
    world.profileError = 404;
    expect(await getAuthenticatedUser(headers())).toBeNull();
    expect(world.rows).toHaveLength(0);
  });

  it("is not taken for signed out when Clerk itself fails", async () => {
    world.profileError = 500;
    await expect(getAuthenticatedUser(headers())).rejects.toThrow("Clerk");
  });
});

describe("a changed email address and name", () => {
  it("is copied from Clerk at sign-in onto the same row, found by the Clerk id", async () => {
    seed({ id: "row", clerkId: "user_b", email: "old@example.test", name: "Old Name" });
    clerkUser("user_b", { email: "new@example.test", name: "New Name" });
    const user = await getAuthenticatedUser(headers());
    expect(user).toMatchObject({ id: "row", email: "new@example.test", name: "New Name" });
    expect(world.rows).toHaveLength(1);
  });

  it("is looked up once per session, however many requests it makes", async () => {
    seed({ id: "row", clerkId: "user_b", email: "b@example.test", name: "B" });
    clerkUser("user_b");
    await Promise.all([getAuthenticatedUser(headers()), getAuthenticatedUser(headers())]);
    await getAuthenticatedUser(headers());
    expect(world.getUserCalls).toBe(1);
    world.sessionId = "sess_2";
    await getAuthenticatedUser(headers());
    expect(world.getUserCalls).toBe(2);
  });

  it("leaves the address as it was when a live account holds the new one, and still copies the name", async () => {
    seed({ id: "row", clerkId: "user_b", email: "old@example.test", name: "Old" });
    seed({ id: "other", clerkId: "user_c", email: "taken@example.test" });
    clerkUser("user_b", { email: "taken@example.test", name: "Fresh" });
    const user = await getAuthenticatedUser(headers());
    expect(user).toMatchObject({ id: "row", email: "old@example.test", name: "Fresh" });
  });

  it("refuses a session whose Clerk user has no verified primary email, or is banned or gone, though the row is known", async () => {
    seed({ id: "row", clerkId: "user_b", email: "b@example.test" });
    clerkUser("user_b", { emailVerified: false });
    expect(await getAuthenticatedUser(headers())).toBeNull();
    clerkUser("user_b", { email: null });
    resetSessionSync();
    expect(await getAuthenticatedUser(headers())).toBeNull();
    clerkUser("user_b", { banned: true });
    resetSessionSync();
    expect(await getAuthenticatedUser(headers())).toBeNull();
    world.clerk.delete("user_b");
    resetSessionSync();
    expect(await getAuthenticatedUser(headers())).toBeNull();
  });

  it("goes on when Clerk cannot be reached, and writes nothing", async () => {
    seed({ id: "row", clerkId: "user_b", email: "b@example.test", name: "B" });
    setClerkApi({ getUser: async () => ({ status: "unavailable" }), getSession: async () => ({ status: "unavailable" }) });
    expect(await getAuthenticatedUser(headers())).toMatchObject({ id: "row" });
    expect(world.events).toHaveLength(0);
  });
});

describe("the site's owner", () => {
  it("is the Clerk user id in SITE_OWNER_CLERK_IDS, so a recycled address is not the owner", async () => {
    vi.stubEnv("SITE_OWNER_CLERK_IDS", "user_a");
    const ownerRow = seed({ id: "owner-row", clerkId: "user_a", email: "owner@example.test" });
    expect(isSiteOwner(ownerRow as never)).toBe(true);

    // The owner's Clerk user is deleted and someone else registers the address
    clerkUser("user_b", { email: "owner@example.test" });
    const stranger = await getAuthenticatedUser(headers());
    expect(stranger?.email).toBe("owner@example.test");
    expect(isSiteOwner(stranger)).toBe(false);
    // and the owner's own row, flagged orphaned, is nobody's either
    expect(isSiteOwner(ownerRow as never)).toBe(false);
    vi.unstubAllEnvs();
  });

  it("is not named by an address any more", async () => {
    vi.stubEnv("SITE_OWNER_EMAILS", "b@example.test");
    seed({ id: "row", clerkId: "user_b", email: "b@example.test" });
    clerkUser("user_b", { email: "b@example.test" });
    expect(isSiteOwner(await getAuthenticatedUser(headers()))).toBe(false);
    vi.unstubAllEnvs();
  });
});

describe("a request with no Clerk session", () => {
  it("is not looked up at Clerk and has no account", async () => {
    world.userId = null;
    expect(await getAuthenticatedUser(headers())).toBeNull();
    expect(world.getUserCalls).toBe(0);
  });
});
