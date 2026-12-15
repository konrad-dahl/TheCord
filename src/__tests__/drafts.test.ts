import { describe, expect, it } from "vitest";
import { draftScope, MAX_DRAFTS, MAX_DRAFT_LENGTH, parseDrafts, withDraft } from "@/lib/drafts";

describe("drafts", () => {
  it("keeps a channel and a conversation with the same id apart", () => {
    expect(draftScope("u1", "a", false)).not.toBe(draftScope("u1", "a", true));
  });

  it("keeps two people's drafts for the same channel apart", () => {
    const first = draftScope("u1", "c1", false);
    const second = draftScope("u2", "c1", false);
    expect(first).not.toBe(second);
    const stored = withDraft(withDraft({}, first, "from the first"), second, "from the second");
    expect(stored[first]).toBe("from the first");
    expect(stored[second]).toBe("from the second");
    expect(withDraft(stored, first, "")).toEqual({ [second]: "from the second" });
  });

  it("reads damaged or foreign storage as no drafts", () => {
    for (const raw of [null, "", "{", "[]", "3", '{"ch:a":5}']) expect(parseDrafts(raw)).toEqual({});
  });

  it("sets, replaces and removes one draft", () => {
    const one = withDraft({}, "ch:a", "hello");
    expect(withDraft(one, "ch:a", "hello there")).toEqual({ "ch:a": "hello there" });
    expect(withDraft(one, "ch:a", "")).toEqual({});
    expect(withDraft(one, "ch:a", "   ")).toEqual({});
  });

  it("drops the draft written longest ago past the limit and cuts long text", () => {
    let d = {};
    for (let i = 0; i <= MAX_DRAFTS; i++) d = withDraft(d, `ch:${i}`, "x");
    expect(Object.keys(d)).toHaveLength(MAX_DRAFTS);
    expect(d).not.toHaveProperty("ch:0");
    expect(withDraft({}, "ch:a", "y".repeat(MAX_DRAFT_LENGTH + 5))["ch:a"]).toHaveLength(MAX_DRAFT_LENGTH);
  });
});
