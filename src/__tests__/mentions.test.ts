// Mention tokens: what the server keeps, what every reader shows (the id is the truth, a removed member reads
// "Deleted user"), how the composer's "@Name" goes back to tokens, and the autocomplete's matching.
import { describe, expect, it } from "vitest";
import {
  acceptMentions,
  filterMembers,
  mentionQueryAt,
  mentionsAsText,
  renderMentions,
  tokenIds,
  toEditable,
  toTokens,
  MAX_MENTIONS,
} from "@/lib/mentions";

const names = new Map([
  ["u-alice", "Alice"],
  ["u-bob", "Bob"],
  ["u-alice2", "Alice"],
]);

describe("tokenIds", () => {
  it("lists each id once, in order", () => {
    expect(tokenIds("<@u-bob> and <@u-alice> and <@u-bob>")).toEqual(["u-bob", "u-alice"]);
  });

  it("ignores text that only looks like a token", () => {
    expect(tokenIds("@alice <@> <@ a> <@a b> < @a> <@a")).toEqual([]);
  });
});

describe("acceptMentions", () => {
  const members = new Set(["u-alice", "u-bob"]);

  it("keeps the token of a member and lists them once", () => {
    expect(acceptMentions("<@u-alice> <@u-alice>", members, "u-bob")).toEqual({
      content: "<@u-alice> <@u-alice>",
      mentioned: ["u-alice"],
    });
  });

  it("turns the token of someone who is not a member into plain text", () => {
    expect(acceptMentions("hi <@u-carla>!", members, "u-bob")).toEqual({ content: "hi @u-carla!", mentioned: [] });
  });

  it("keeps the author's own token in the text and gives it no row", () => {
    expect(acceptMentions("<@u-bob>", members, "u-bob")).toEqual({ content: "<@u-bob>", mentioned: [] });
  });

  it("stores at most MAX_MENTIONS rows", () => {
    const many = Array.from({ length: MAX_MENTIONS + 5 }, (_, i) => `u${i}`);
    const text = many.map((id) => `<@${id}>`).join(" ");
    expect(acceptMentions(text, new Set(many), "x").mentioned).toHaveLength(MAX_MENTIONS);
  });
});

describe("renderMentions", () => {
  it("shows a token as @Name from the member list", () => {
    expect(renderMentions("hej <@u-bob>!", names, "Deleted user")).toEqual([
      { type: "text", text: "hej " },
      { type: "mention", userId: "u-bob", name: "Bob", removed: false },
      { type: "text", text: "!" },
    ]);
  });

  it("shows a member who is gone as Deleted user, and keeps the id", () => {
    expect(renderMentions("<@u-gone>", names, "Deleted user")).toEqual([
      { type: "mention", userId: "u-gone", name: "Deleted user", removed: true },
    ]);
    expect(mentionsAsText("hi <@u-gone> and <@u-bob>", names, "Raderad användare")).toBe("hi @Raderad användare and @Bob");
  });

  it("tells two members with the same name apart by their ids", () => {
    const segments = renderMentions("<@u-alice> <@u-alice2>", names, "Deleted user");
    expect(segments.filter((s) => s.type === "mention").map((s) => s.type === "mention" && s.userId)).toEqual(["u-alice", "u-alice2"]);
  });

  it("leaves text with no token as one text segment", () => {
    expect(renderMentions("just text with @alice", names, "x")).toEqual([{ type: "text", text: "just text with @alice" }]);
    expect(renderMentions("", names, "x")).toEqual([]);
  });
});

describe("toTokens and toEditable", () => {
  it("writes the token of a picked name and leaves a typed name alone", () => {
    expect(toTokens("hi @Bob and @Carla", [{ userId: "u-bob", name: "Bob" }])).toBe("hi <@u-bob> and @Carla");
  });

  it("keeps two picks of the same name as two people, in the order they were made", () => {
    const picks = [
      { userId: "u-alice", name: "Alice" },
      { userId: "u-alice2", name: "Alice" },
    ];
    expect(toTokens("@Alice then @Alice", picks)).toBe("<@u-alice> then <@u-alice2>");
  });

  it("prefers the longer name over its own prefix", () => {
    const picks = [
      { userId: "u-ann", name: "Ann" },
      { userId: "u-annlee", name: "Ann Lee" },
    ];
    expect(toTokens("@Ann Lee and @Ann", picks)).toBe("<@u-annlee> and <@u-ann>");
  });

  it("handles a name with regular-expression characters", () => {
    expect(toTokens("@A.B (x)", [{ userId: "u1", name: "A.B (x)" }])).toBe("<@u1>");
    expect(toTokens("@AxB", [{ userId: "u1", name: "A.B" }])).toBe("@AxB");
  });

  it("round-trips: what is opened for editing is saved back as the same tokens", () => {
    const content = "<@u-alice2> look, <@u-bob> and <@u-alice>";
    const { text, picks } = toEditable(content, names, "Deleted user");
    expect(text).toBe("@Alice look, @Bob and @Alice");
    expect(toTokens(text, picks)).toBe(content);
  });
});

describe("the autocomplete", () => {
  const people = [{ name: "Bob" }, { name: "Alice" }, { name: "Carla" }, { name: "Barbara" }];

  it("offers every member for a bare @, the ones that start with the query first, then the ones that contain it", () => {
    expect(filterMembers(people, "").map((m) => m.name)).toEqual(["Bob", "Alice", "Carla", "Barbara"]);
    expect(filterMembers(people, "b").map((m) => m.name)).toEqual(["Bob", "Barbara"]);
    expect(filterMembers(people, "ar").map((m) => m.name)).toEqual(["Carla", "Barbara"]);
    expect(filterMembers(people, "ALI").map((m) => m.name)).toEqual(["Alice"]);
    expect(filterMembers(people, "zzz")).toEqual([]);
  });

  it("caps the list", () => {
    expect(filterMembers(people, "", 2)).toHaveLength(2);
  });

  it("finds the @ the caret is in", () => {
    expect(mentionQueryAt("hi @al", 6)).toEqual({ query: "al", start: 3 });
    expect(mentionQueryAt("@", 1)).toEqual({ query: "", start: 0 });
    expect(mentionQueryAt("hi @Alice Li", 12)).toEqual({ query: "Alice Li", start: 3 });
  });

  it("opens nothing for an email address, a caret before the @ or a new line", () => {
    expect(mentionQueryAt("me@example.test", 15)).toBeNull();
    expect(mentionQueryAt("hi @al", 2)).toBeNull();
    expect(mentionQueryAt("@al\nnext", 8)).toBeNull();
    expect(mentionQueryAt("no at sign", 5)).toBeNull();
  });
});
