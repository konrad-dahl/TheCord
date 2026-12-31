// The piece of a message a search hit shows: the text around the first word that matched, the matched words marked, and an ellipsis
// where the piece stops short of the message. It is made on the person's device from the decrypted text.
import { describe, expect, it } from "vitest";
import { snippetOf } from "@/components/chat/EncryptedServerWorkspace";
import { snippetSource } from "@/lib/search";

const plain = (parts: { text: string }[]) => parts.map((p) => p.text).join("");
const marked = (parts: { text: string; match: boolean }[]) => parts.filter((p) => p.match).map((p) => p.text);
const words = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `word${from + i}`).join(" ");

describe("the snippet of a hit", () => {
  it("is the whole message, with no ellipsis, when that is short", () => {
    const parts = snippetOf("alpha beta gamma.", "gamma");
    expect(plain(parts)).toBe("alpha beta gamma.");
    expect(marked(parts)).toEqual(["gamma"]);
  });

  it("ends in an ellipsis when the message goes on, and starts with one when it began before", () => {
    const start = plain(snippetOf(`needle ${words(80)}`, "needle"));
    expect(start.startsWith("needle word0")).toBe(true);
    expect(start.endsWith("…")).toBe(true);
    const end = plain(snippetOf(`${words(80)} needle`, "needle"));
    expect(end.startsWith("…")).toBe(true);
    expect(end.endsWith("needle")).toBe(true);
    const middle = plain(snippetOf(`${words(80)} needle ${words(80, 80)}`, "needle"));
    expect(middle.startsWith("…")).toBe(true);
    expect(middle.endsWith("…")).toBe(true);
    expect(middle).toContain("needle");
  });

  it("marks the words whole and the last one as a prefix, whatever their case and accents, as the person sees them", () => {
    expect(marked(snippetOf("Vi ses på Ön, vid ångbåten", "on ang"))).toEqual(["Ön", "ångbåten"]);
    expect(marked(snippetOf("planning the plan", "plan the"))).toEqual(["the", "plan"]);
  });

  it("leaves mention tokens and folded white space out, and markup stays text", () => {
    expect(snippetSource("<@u1> hello   there\nfriend")).toBe("hello there friend");
    const parts = snippetOf("<@u1> hello   <b>there</b>", "there");
    expect(plain(parts)).toBe("hello <b>there</b>");
    expect(marked(parts)).toEqual(["there"]);
  });

  it("is the start of the message when no word of it is placed", () => {
    const parts = snippetOf(words(80), "zebra");
    expect(marked(parts)).toEqual([]);
    expect(plain(parts).startsWith("word0 word1")).toBe(true);
    expect(plain(parts).endsWith("…")).toBe(true);
  });
});
