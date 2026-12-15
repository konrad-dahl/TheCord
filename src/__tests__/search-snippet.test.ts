// A snippet that is only a piece of its message ends in an ellipsis (and starts with one when the message goes on before it).
import { describe, expect, it } from "vitest";
import { markCuts, snippetSource, toSnippetParts, MARK_START, MARK_END } from "@/lib/search";

const marked = (text: string, word: string) => text.replace(word, `${MARK_START}${word}${MARK_END}`);
const plain = (parts: { text: string }[]) => parts.map((p) => p.text).join("");

describe("markCuts", () => {
  const message = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu";

  it("leaves a snippet that is the whole message as it is", () => {
    const parts = toSnippetParts(marked(message, "gamma"));
    expect(markCuts(parts, message)).toEqual(parts);
  });

  it("ends a snippet cut at the end in an ellipsis", () => {
    const piece = "alpha beta gamma delta epsilon";
    const out = markCuts(toSnippetParts(marked(piece, "gamma")), message);
    expect(plain(out)).toBe("alpha beta gamma delta epsilon…");
    expect(out.at(-1)).toEqual({ text: "…", match: false });
    expect(out.filter((p) => p.match).map((p) => p.text)).toEqual(["gamma"]);
  });

  it("starts a snippet cut at the start with an ellipsis, and does not end it with one", () => {
    const piece = "theta iota kappa lambda mu";
    expect(plain(markCuts(toSnippetParts(marked(piece, "kappa")), message))).toBe("…theta iota kappa lambda mu");
  });

  it("marks both ends of a piece from the middle", () => {
    const piece = "delta epsilon zeta";
    expect(plain(markCuts(toSnippetParts(marked(piece, "zeta")), message))).toBe("…delta epsilon zeta…");
  });

  it("finds the cut in the text the database was given: mention tokens and folded white space", () => {
    const content = "<@u1> hello   there\nfriend and a long tail of words after it";
    expect(snippetSource(content)).toBe("hello there friend and a long tail of words after it");
    expect(plain(markCuts(toSnippetParts(marked("hello there friend", "friend")), content))).toBe("hello there friend…");
    const whole = toSnippetParts(marked(snippetSource(content), "friend"));
    expect(markCuts(whole, content)).toEqual(whole);
  });

  it("adds no ellipsis to a piece that is the whole message less its closing full stop", () => {
    const content = "Thursday critique starts here: one thread per piece, newest on top.";
    const piece = "Thursday critique starts here: one thread per piece, newest on top";
    const parts = toSnippetParts(marked(piece, "starts"));
    expect(markCuts(parts, content)).toEqual(parts);
    expect(plain(markCuts(parts, content))).toBe(piece);
  });

  it("still ends in an ellipsis when the piece leaves a real word out at the end", () => {
    const content = "Thursday critique starts here: one thread per piece, newest on top. Bring coffee.";
    const piece = "Thursday critique starts here: one thread per piece, newest on top";
    expect(plain(markCuts(toSnippetParts(marked(piece, "starts")), content))).toBe(`${piece}…`);
  });

  it("says the piece stops short when it cannot be placed in the text", () => {
    expect(plain(markCuts(toSnippetParts("not in it"), message))).toBe("not in it…");
  });
});
