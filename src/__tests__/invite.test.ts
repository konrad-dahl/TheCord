// What the join field accepts: a link in either language, or the bare code.
import { describe, expect, it } from "vitest";
import { inviteCodeFrom } from "@/site/invite";
import { pathTo } from "@/site/routes";

describe("inviteCodeFrom", () => {
  it("takes a bare code", () => {
    expect(inviteCodeFrom("Hq3ZpL9xWd")).toBe("Hq3ZpL9xWd");
    expect(inviteCodeFrom("  Tn7KbR2mVs \n")).toBe("Tn7KbR2mVs");
    expect(inviteCodeFrom("a_b-c_d-eF")).toBe("a_b-c_d-eF");
  });
  it("takes the code out of a full link in either language", () => {
    expect(inviteCodeFrom("https://thecord.konradsystems.se/invite/Hq3ZpL9xWd")).toBe("Hq3ZpL9xWd");
    expect(inviteCodeFrom("https://thecord.konradsystems.se/en/invite/Hq3ZpL9xWd")).toBe("Hq3ZpL9xWd");
    expect(inviteCodeFrom("thecord.konradsystems.se/invite/Hq3ZpL9xWd")).toBe("Hq3ZpL9xWd");
    expect(inviteCodeFrom("http://localhost:3110/invite/Hq3ZpL9xWd/")).toBe("Hq3ZpL9xWd");
    expect(inviteCodeFrom("/invite/Hq3ZpL9xWd?utm=x#top")).toBe("Hq3ZpL9xWd");
  });
  it("reads back what pathTo writes", () => {
    for (const lang of ["sv", "en"] as const) {
      expect(inviteCodeFrom(`https://example.test${pathTo(lang, "invite", { code: "Yc5JfA8uQe" })}`)).toBe("Yc5JfA8uQe");
    }
  });
  it("refuses text that is no invite", () => {
    expect(inviteCodeFrom("")).toBeNull();
    expect(inviteCodeFrom("   ")).toBeNull();
    expect(inviteCodeFrom("hej")).toBeNull();
    expect(inviteCodeFrom("two words here")).toBeNull();
    expect(inviteCodeFrom("https://thecord.konradsystems.se/servers")).toBeNull();
    expect(inviteCodeFrom("https://thecord.konradsystems.se/invite/")).toBeNull();
    expect(inviteCodeFrom("ab/cd/efghijkl")).toBeNull();
  });
});
