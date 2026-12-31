import { describe, expect, it } from "vitest";
import { parseMutedServers } from "@/lib/notifications";

describe("the old browser-only list of muted servers", () => {
  it("reads the array the browser stored", () => {
    expect(parseMutedServers('["a","b"]')).toEqual(["a", "b"]);
  });

  it("reads nothing, damaged text and other shapes as no server", () => {
    for (const raw of [null, "", "not json", "{}", '"a"', "42", "null"]) {
      expect(parseMutedServers(raw), String(raw)).toEqual([]);
    }
  });

  it("keeps only the ids that are text, once each", () => {
    expect(parseMutedServers('["a", 3, null, {"x":1}, "b", "a"]')).toEqual(["a", "b"]);
  });
});
