// Both languages carry the same keys, and no string is left empty.
import { describe, expect, it } from "vitest";
import { dictionary, getT, translateError } from "@/i18n/dictionary";

const keys = (o: object, prefix = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));

describe("dictionary", () => {
  it("has the same keys in English and Swedish", () => {
    expect(keys(dictionary.sv).sort()).toEqual(keys(dictionary.en).sort());
  });
  it("has no empty string in either language", () => {
    for (const lang of ["en", "sv"] as const) {
      expect(JSON.stringify(dictionary[lang])).not.toContain('""');
    }
  });
  it("names its own language", () => {
    expect(dictionary.en.htmlLang).toBe("en");
    expect(dictionary.sv.htmlLang).toBe("sv");
  });
});

describe("getT", () => {
  it("returns the text and the error translation of the page's language", () => {
    expect(getT("sv").t).toBe(dictionary.sv);
    expect(getT("en").t).toBe(dictionary.en);
    expect(getT("sv").err("Member not found")).toBe(translateError("sv", "Member not found"));
    expect(getT("en").err("Member not found")).toBe("Member not found");
  });
});
