// A person's email address reaches only that person. The functions that describe someone else to a browser never
// carry it, whatever the row they are given holds.
import { describe, expect, it } from "vitest";
import { MemberRole } from "@prisma/client";
import { PUBLIC_USER_SELECT, toPublicMember, toPublicMessage, toPublicUser } from "@/lib/public-user";

const named = { id: "u1", name: "Alice Berg", email: "alice.berg@example.test" };
const unnamed = { id: "u2", name: null, email: "bo.secret@example.test" };
const blank = { id: "u3", name: "   ", email: "cia@example.test" };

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

  it("falls back to the part before the @ when there is no name, and sends no address with it", () => {
    for (const row of [unnamed, blank]) {
      const out = toPublicUser(row);
      expect(out.name).toBe(row.email.split("@")[0]);
      expect(JSON.stringify(out)).not.toContain("@");
    }
  });

  it("trims the name", () => {
    expect(toPublicUser({ ...named, name: "  Alice  " }).name).toBe("Alice");
  });
});

describe("toPublicMember and toPublicMessage", () => {
  const at = new Date("2026-12-14T10:00:00Z");
  const member = { id: "m1", role: MemberRole.GUEST, userId: "u2", serverId: "s1", createdAt: at, user: unnamed };
  const message = {
    id: "msg1",
    clientId: "c1",
    content: "hello",
    status: "SENT",
    sentAt: at,
    sequence: 1,
    memberId: "m1",
    serverId: "s1",
    channelId: "c1",
    createdAt: at,
    member,
  };

  it("describe the person with an id and a name", () => {
    expect(toPublicMember(member).user).toEqual({ id: "u2", name: "bo.secret", avatarId: null });
    expect(toPublicMessage(message).member?.user).toEqual({ id: "u2", name: "bo.secret", avatarId: null });
  });

  it("carry no email address anywhere in what they return", () => {
    const text = JSON.stringify([toPublicMember(member), toPublicMessage(message)]);
    expect(text).not.toContain("email");
    expect(text).not.toContain("@");
  });

  it("name the channel a message was written in", () => {
    expect(toPublicMessage(message).channelId).toBe("c1");
  });

  it("keep a message from a deleted account, with no member", () => {
    expect(toPublicMessage({ ...message, memberId: null, member: null }).member).toBeNull();
  });
});

describe("PUBLIC_USER_SELECT", () => {
  it("reads the three columns the name needs", () => {
    expect(PUBLIC_USER_SELECT).toEqual({ id: true, name: true, email: true, avatarId: true });
  });
});
