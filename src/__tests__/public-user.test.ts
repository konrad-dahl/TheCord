// A person's email address reaches only that person. The functions that describe someone else to a browser never
// carry it, whatever the row they are given holds.
import { describe, expect, it } from "vitest";
import { MemberRole } from "@prisma/client";
import { PUBLIC_USER_SELECT, toPublicMember, toPublicUser } from "@/lib/public-user";

const named = { id: "u1", name: "Alice Berg", email: "alice.berg@example.test" };
const unnamed = { id: "u2", name: null, sealedEmail: "bo.secret@example.test" };
const blank = { id: "u3", name: "   ", sealedEmail: "cia@example.test" };

describe("toPublicUser", () => {
  it("returns an id and a name and nothing else", () => {
    expect(toPublicUser(named)).toEqual({ id: "u1", name: "Alice Berg", avatarId: null });
    expect(Object.keys(toPublicUser(named)).sort()).toEqual(["avatarId", "id", "name"]);
  });

  it("never carries the email address, whatever else the row holds", () => {
    const row = { ...named, clerkId: "user_123", createdAt: new Date(), memberships: [] };
    const out = toPublicUser(row);
    expect(out).not.toHaveProperty("email");
    expect(out).not.toHaveProperty("clerkId");
    expect(JSON.stringify(out)).not.toContain("@");
  });

  it("takes nothing from the address when there is no name", () => {
    for (const row of [unnamed, blank]) {
      const out = toPublicUser(row);
      expect(out.name).toBe("?");
    }
  });

  it("trims the name", () => {
    expect(toPublicUser({ ...named, name: "  Alice  " }).name).toBe("Alice");
  });
});

describe("toPublicMember", () => {
  const at = new Date("2026-12-14T10:00:00Z");
  const member = { id: "m1", role: MemberRole.GUEST, userId: "u2", serverId: "s1", createdAt: at, user: unnamed };

  it("describes the person with an id and a name", () => {
    expect(toPublicMember(member).user).toEqual({ id: "u2", name: "?", avatarId: null });
  });

  it("carries no email address anywhere in what it returns", () => {
    const text = JSON.stringify(toPublicMember(member));
    expect(text).not.toContain("email");
    expect(text).not.toContain("@");
  });
});

describe("PUBLIC_USER_SELECT", () => {
  it("reads what the name and the picture need, and never the address", () => {
    expect(PUBLIC_USER_SELECT).toEqual({ id: true, name: true, avatarId: true });
  });
});
