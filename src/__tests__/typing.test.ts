// What the client keeps about who is typing: the three forms of the line, the six seconds a signal lasts, the person's
// own message ending it, and the order the names come in.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  TYPING_EXPIRES_MS,
  clearTyping,
  nextTypingExpiry,
  noteTyping,
  pruneTyping,
  typersIn,
  typingLine,
  type TypingMap,
} from "@/lib/realtime/typing";
import { dictionary } from "@/i18n/dictionary";

describe("the typing line", () => {
  it("is empty when nobody is typing", () => {
    expect(typingLine([])).toEqual({ kind: "none" });
  });
  it("names one person", () => {
    expect(typingLine(["Anna"])).toEqual({ kind: "one", names: ["Anna"] });
  });
  it("names two people", () => {
    expect(typingLine(["Anna", "Bo"])).toEqual({ kind: "two", names: ["Anna", "Bo"] });
  });
  it("says several people from three on, and names no one", () => {
    expect(typingLine(["Anna", "Bo", "Cleo"])).toEqual({ kind: "several" });
    expect(typingLine(["Anna", "Bo", "Cleo", "Dag", "Eli"])).toEqual({ kind: "several" });
  });

  it("reads right in English", () => {
    const { chat } = dictionary.en;
    expect(chat.typingOne("Anna")).toBe("Anna is typing…");
    expect(chat.typingTwo("Anna", "Bo")).toBe("Anna and Bo are typing…");
    expect(chat.typingSeveral).toBe("Several people are typing…");
  });
  it("reads right in Swedish", () => {
    const { chat } = dictionary.sv;
    expect(chat.typingOne("Anna")).toBe("Anna skriver…");
    expect(chat.typingTwo("Anna", "Bo")).toBe("Anna och Bo skriver…");
    expect(chat.typingSeveral).toBe("Flera personer skriver…");
  });
});

describe("the picture of who is typing", () => {
  const t0 = 1_000_000;

  it("holds a signal for six seconds", () => {
    const map = noteTyping({}, "c1", "anna", t0);
    expect(typersIn(map, "c1", "me", t0 + TYPING_EXPIRES_MS - 1)).toEqual(["anna"]);
    expect(typersIn(map, "c1", "me", t0 + TYPING_EXPIRES_MS)).toEqual([]);
  });

  it("drops a name six seconds after its last signal, and a new signal moves that time", () => {
    let map = noteTyping({}, "c1", "anna", t0);
    map = noteTyping(map, "c1", "anna", t0 + 3000);

    expect(pruneTyping(map, t0 + TYPING_EXPIRES_MS)).toBe(map); // the first signal has run out, the renewed one has not
    expect(typersIn(map, "c1", "me", t0 + TYPING_EXPIRES_MS)).toEqual(["anna"]);
    expect(pruneTyping(map, t0 + 3000 + TYPING_EXPIRES_MS)).toEqual({});
  });

  it("knows when the next signal runs out, so one timer is enough", () => {
    expect(nextTypingExpiry({})).toBeNull();
    let map = noteTyping({}, "c1", "anna", t0);
    map = noteTyping(map, "c2", "bo", t0 + 2000);
    expect(nextTypingExpiry(map)).toBe(t0 + TYPING_EXPIRES_MS);
    expect(nextTypingExpiry(pruneTyping(map, t0 + TYPING_EXPIRES_MS))).toBe(t0 + 2000 + TYPING_EXPIRES_MS);
  });

  it("drops a name at once when that person's message arrives, in that channel only", () => {
    let map = noteTyping({}, "c1", "anna", t0);
    map = noteTyping(map, "c1", "bo", t0);
    map = noteTyping(map, "c2", "anna", t0);

    map = clearTyping(map, "c1", "anna");
    expect(typersIn(map, "c1", "me", t0)).toEqual(["bo"]);
    expect(typersIn(map, "c2", "me", t0)).toEqual(["anna"]);
  });

  it("leaves the same map when there is nothing to clear or to drop", () => {
    const map = noteTyping({}, "c1", "anna", t0);
    expect(clearTyping(map, "c1", "bo")).toBe(map);
    expect(clearTyping(map, "c9", "anna")).toBe(map);
    expect(pruneTyping(map, t0)).toBe(map);
  });

  it("leaves out the viewer, and keeps the channels apart", () => {
    let map = noteTyping({}, "c1", "me", t0);
    map = noteTyping(map, "c2", "anna", t0);
    expect(typersIn(map, "c1", "me", t0)).toEqual([]);
    expect(typersIn(map, "c1", "someone", t0)).toEqual(["me"]);
    expect(typersIn(map, "c2", "me", t0)).toEqual(["anna"]);
  });

  it("names the one who started first first, and keeps their place while they go on typing", () => {
    let map: TypingMap = noteTyping({}, "c1", "anna", t0);
    map = noteTyping(map, "c1", "bo", t0 + 1000);
    map = noteTyping(map, "c1", "anna", t0 + 4000);
    expect(typersIn(map, "c1", "me", t0 + 4000)).toEqual(["anna", "bo"]);
  });

  it("starts the place over for someone who stopped and began again", () => {
    let map: TypingMap = noteTyping({}, "c1", "anna", t0);
    map = noteTyping(map, "c1", "bo", t0 + 1000);
    map = noteTyping(map, "c1", "anna", t0 + 10_000); // her first signal had long run out
    expect(typersIn(map, "c1", "me", t0 + 10_000)).toEqual(["anna"]); // bo's signal ran out too
    map = noteTyping(map, "c1", "bo", t0 + 10_500);
    expect(typersIn(map, "c1", "me", t0 + 10_500)).toEqual(["anna", "bo"]);
  });
});

describe("the privacy policy and the privacy page of the docs", () => {
  const sentences = (doc: { sections: { blocks: (string | string[])[] }[] }) => doc.sections.flatMap((s) => s.blocks.flat()).join(" ");

  it("say in both languages that members see who is online and typing, and that none of it is stored", () => {
    const en = sentences(dictionary.en.privacy);
    const sv = sentences(dictionary.sv.privacy);
    expect(en).toContain("Presence and typing");
    expect(en).toMatch(/members of your servers see whether you are online, idle or offline, and when you are typing/);
    expect(en).toMatch(/None of it is stored/);
    expect(sv).toContain("Närvaro och skrivning");
    expect(sv).toMatch(/ser medlemmarna i dina servrar om du är online, inaktiv eller offline, och när du skriver/);
    expect(sv).toMatch(/Inget av det sparas/);
  });

  it("say the same in docs/privacy-and-data.md", () => {
    const readme = readFileSync("docs/privacy-and-data.md", "utf8");
    const privacy = readme.slice(readme.indexOf("## Privacy and data"), readme.indexOf("## Guidelines, reporting and accessibility"));
    expect(privacy).toContain("**Presence and typing.**");
    expect(privacy).toMatch(/members of your servers see whether you are online and when you are typing/);
    expect(privacy).toMatch(/never written to the database/);
  });
});
