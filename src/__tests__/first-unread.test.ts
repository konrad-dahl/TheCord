import { describe, expect, it } from "vitest";
import { findFirstUnread } from "@/lib/first-unread";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 15, 10, minute)).toISOString();
const msg = (id: string, minute: number, by = "other", status = "SENT") => ({
  id,
  status,
  createdAt: at(minute),
  member: { user: { id: by } },
});

describe("findFirstUnread", () => {
  const list = [msg("a", 1), msg("b", 2), msg("c", 3), msg("d", 4)];

  it("is the first message after the marker", () => {
    expect(findFirstUnread(list, at(2), "me", false)).toEqual({ id: "c", known: true });
  });

  it("is nothing when the marker is at the newest message or there is no marker", () => {
    expect(findFirstUnread(list, at(4), "me", false).id).toBeNull();
    expect(findFirstUnread(list, null, "me", false).id).toBeNull();
  });

  it("skips the viewer's own messages and messages not yet stored", () => {
    const mixed = [msg("a", 1), msg("b", 2, "me"), msg("c", 3, "other", "PENDING"), msg("d", 4)];
    expect(findFirstUnread(mixed, at(1), "me", false).id).toBe("d");
    expect(findFirstUnread([msg("a", 1), msg("b", 2, "me")], at(1), "me", false).id).toBeNull();
  });

  it("is not known while every held message is unread and older ones exist", () => {
    expect(findFirstUnread(list, at(0), "me", true)).toEqual({ id: "a", known: false });
    expect(findFirstUnread(list, at(0), "me", false)).toEqual({ id: "a", known: true });
    expect(findFirstUnread(list, at(1), "me", true).known).toBe(true);
  });

  it("treats a message whose author is gone as someone else's", () => {
    expect(findFirstUnread([{ id: "x", status: "SENT", createdAt: at(5), member: null }], at(1), "me", false).id).toBe("x");
  });

  it("reads the author from the account, so a message of the viewer's from before a removal is never unread", () => {
    const own = { id: "o", status: "SENT", createdAt: at(5), author: { id: "me" }, member: null };
    const kicked = { id: "k", status: "SENT", createdAt: at(6), author: { id: "gone" }, member: null };
    expect(findFirstUnread([own], at(1), "me", false).id).toBeNull();
    expect(findFirstUnread([own, kicked], at(1), "me", false).id).toBe("k");
  });
});
