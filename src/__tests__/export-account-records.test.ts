// @vitest-environment node
// What the data export holds beside a person's words: their devices, passkeys, push addresses and invites, and the counts of
// the servers they own and are in. The route is the real one over a stand-in that returns whole rows, keys and tokens included,
// so what is left out is left out by the route.
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

const { db, records } = await vi.hoisted(async () => {
  const { createFakeFilesDb } = await import("./fake-files-db");
  const { createAccountRecords } = await import("./fake-account-records");
  return { db: createFakeFilesDb(), records: createAccountRecords() };
});

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("@/lib/security-events", async () => (await import("./no-security-events")).noSecurityEvents());
vi.mock("@/lib/auth", () => ({ getVerifiedUser: async () => ({ user: { id: "alice" }, refusal: null }) }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: async () => null }));
vi.mock("@/lib/prisma", () => {
  const server = (id: string) => ({ id, name: `Server ${id}`, nameSealed: null, createdAt: new Date("2026-12-01T00:00:00Z") });
  const message = (id: string, serverId: string) => ({
    id,
    serverId,
    server: server(serverId),
    channelId: "c1",
    channel: { name: "general", nameSealed: null, isPrivate: false },
    content: "hello",
    sentAt: new Date("2026-12-02T00:00:00Z"),
    replyToId: null,
    editedAt: null,
  });
  return {
    prisma: {
      ...db.prisma,
      ...records.models,
      message: { findMany: async () => [message("m1", "s1"), message("m2", "s2"), message("m3", "s1")] },
      user: {
        findUnique: async () => ({
          id: "alice",
          createdAt: new Date(),
          memberships: ["s1", "s2", "s3"].map((id) => ({ server: server(id), role: "GUEST", createdAt: new Date(), reads: [], notifications: [] })),
          reactions: [],
          mentions: [],
          servers: [{ ...server("s1"), isRestricted: false, description: null, iconId: null, _count: { members: 4, messages: 9 } }],
        }),
      },
    },
  };
});

import { GET as EXPORT } from "@/app/api/user/export/route";

const at = new Date("2026-12-20T10:00:00Z");

describe("GET /api/user/export", () => {
  it("holds the person's own devices, passkeys, push addresses and invites, without a key or a token", async () => {
    records.rows.e2eeDevice.push({ userId: "alice", id: "dev-a", certificate: "CERT", createdAt: at, revokedAt: null }, { userId: "bob", id: "dev-b", createdAt: at, revokedAt: null });
    records.rows.passkey.push({ userId: "alice", name: "Laptop", credentialId: "CRED", publicKey: "KEY", createdAt: at, lastUsedAt: null }, { userId: "bob", name: "Bob's phone", createdAt: at, lastUsedAt: null });
    records.rows.pushSubscription.push(
      { userId: "alice", endpoint: "https://push.example/a", p256dh: "P256", auth: "AUTH", language: "sv", createdAt: at },
      { userId: "bob", endpoint: "https://push.example/b", language: "en", createdAt: at },
    );
    records.rows.invite.push(
      { createdById: "alice", token: "TOKEN", preview: "PREVIEW", server: { id: "s1", name: "Server s1", nameSealed: null }, createdAt: at, expiresAt: at, maxUses: 3, uses: 1, revokedAt: null },
      { createdById: "bob", token: "OTHER", server: { id: "s2", name: "Server s2", nameSealed: null }, createdAt: at, expiresAt: at, maxUses: null, uses: 0, revokedAt: null },
    );

    const response = await EXPORT(new NextRequest("http://localhost/api/user/export"));
    expect(response.status).toBe(200);
    const body = await response.json();

    const when = at.toISOString();
    expect(body.devices).toEqual([{ id: "dev-a", addedAt: when, removedAt: null }]);
    expect(body.passkeys).toEqual([{ name: "Laptop", addedAt: when, lastUsedAt: null }]);
    expect(body.pushAddresses).toEqual([{ address: "https://push.example/a", language: "sv", addedAt: when }]);
    expect(body.invites).toEqual([{ serverId: "s1", serverName: "Server s1", createdAt: when, expiresAt: when, maxUses: 3, uses: 1, revokedAt: null }]);
    expect(JSON.stringify(body)).not.toMatch(/CERT|CRED|"KEY"|P256|AUTH|TOKEN|PREVIEW/);
    expect(body.memberships.map((m: { messageCount: number }) => m.messageCount)).toEqual([2, 1, 0]);
    expect(body.ownedServers).toMatchObject([{ id: "s1", memberCount: 4, messageCount: 9 }]);
  });
});
