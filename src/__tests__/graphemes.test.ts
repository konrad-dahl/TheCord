import { describe, expect, it } from "vitest";
import { firstGrapheme, nameInitial } from "@/lib/graphemes";

describe("the first character of a name", () => {
  it("is a whole emoji sequence: a family, a flag, a skin tone", () => {
    expect(firstGrapheme("\u{1F468}‍\u{1F469}‍\u{1F467} crew")).toBe("\u{1F468}‍\u{1F469}‍\u{1F467}");
    expect(firstGrapheme("\u{1F3F3}️‍\u{1F308} pride")).toBe("\u{1F3F3}️‍\u{1F308}");
    expect(firstGrapheme("\u{1F44D}\u{1F3FD} thumbs")).toBe("\u{1F44D}\u{1F3FD}");
  });

  it("is a letter with its accent, and an ordinary letter as it is", () => {
    expect(firstGrapheme("école")).toBe("é");
    expect(firstGrapheme("alice")).toBe("a");
  });

  it("is empty for an empty text", () => {
    expect(firstGrapheme("")).toBe("");
  });
});

describe("nameInitial", () => {
  it("keeps a name that starts with a surrogate pair whole", () => {
    expect(nameInitial("\u{1F600}Anna")).toBe("\u{1F600}");
  });

  it("capitalizes the first letter of a plain name", () => {
    expect(nameInitial("anna")).toBe("A");
  });
});
