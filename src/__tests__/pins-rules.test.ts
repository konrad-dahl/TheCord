// The pure rules of pins and message links: who may pin, when a channel is full, how the list of pins follows a change,
// and the address of a message in both languages.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PIN_LIMIT, canPinMessages, hasRoomForPin, withPinChange } from "@/lib/pins";
import { messageIdFromParam, messagePath } from "@/lib/message-link";

describe("who pins and how many", () => {
  it("is the owner and the moderators", () => {
    expect(canPinMessages("OWNER")).toBe(true);
    expect(canPinMessages("MODERATOR")).toBe(true);
    expect(canPinMessages("GUEST")).toBe(false);
  });

  it("takes pins up to the limit and no more", () => {
    expect(PIN_LIMIT).toBe(50);
    expect(hasRoomForPin(0)).toBe(true);
    expect(hasRoomForPin(PIN_LIMIT - 1)).toBe(true);
    expect(hasRoomForPin(PIN_LIMIT)).toBe(false);
  });
});

describe("the list of pins after a change", () => {
  const a = { id: "a", pinnedAt: "2026-12-15T10:00:00.000Z" };
  const b = { id: "b", pinnedAt: "2026-12-15T11:00:00.000Z" };

  it("puts a new pin first and replaces an older copy of the same message", () => {
    expect(withPinChange([a], b).map((m) => m.id)).toEqual(["b", "a"]);
    expect(withPinChange([a, b], { ...a, pinnedAt: "2026-12-15T12:00:00.000Z" }).map((m) => m.id)).toEqual(["a", "b"]);
  });

  it("drops a message that was unpinned, and returns the same list when it was not there", () => {
    expect(withPinChange([b, a], { id: "b", pinnedAt: null })).toEqual([a]);
    const list = [a];
    expect(withPinChange(list, { id: "x", pinnedAt: null })).toBe(list);
  });

  it("gives the same list when the same event arrives twice", () => {
    expect(withPinChange(withPinChange([a], b), b)).toEqual(withPinChange([a], b));
  });
});

describe("the address of a message", () => {
  it("is the channel's address with ?m=<id>, under /en for English", () => {
    expect(messagePath("sv", "s1", "c1", "m1")).toBe("/servers/s1/c1?m=m1");
    expect(messagePath("en", "s1", "c1", "m1")).toBe("/en/servers/s1/c1?m=m1");
  });

  it("takes only the shape of an id from the address", () => {
    expect(messageIdFromParam("3f2a9c1e-0b7d-4c55-9a1e-6d2f8b7c4a10")).toBe("3f2a9c1e-0b7d-4c55-9a1e-6d2f8b7c4a10");
    expect(messageIdFromParam(["m1", "m2"])).toBe("m1");
    for (const bad of [undefined, "", "a b", "x/../y", "<script>", "a".repeat(65), "m\u0000"]) expect(messageIdFromParam(bad)).toBeNull();
  });
});

describe("the migration", () => {
  it("adds the column, its index and the two audit actions, and changes no row", () => {
    const dir = join(__dirname, "../../prisma/migrations");
    const name = readdirSync(dir).find((e) => e.endsWith("_pinned_messages"))!;
    const sql = readFileSync(join(dir, name, "migration.sql"), "utf8").replace(/^--.*$/gm, "").replace(/\s+/g, " ").trim();
    expect(sql).toBe(
      `ALTER TYPE "ModerationAction" ADD VALUE 'PIN'; ALTER TYPE "ModerationAction" ADD VALUE 'UNPIN'; ` +
        `ALTER TABLE "Message" ADD COLUMN "pinnedAt" TIMESTAMP(3); CREATE INDEX "Message_channelId_pinnedAt_idx" ON "Message"("channelId", "pinnedAt");`,
    );
  });
});
