// What the join field accepts: a link in either language, or the bare code.
import { describe, expect, it } from "vitest";
import { inviteCodeFrom, inviteLink } from "@/site/invite";
import { pathTo } from "@/site/routes";

describe("inviteCodeFrom", () => {
  it("takes a bare code", () => {
    expect(inviteCodeFrom("Hq3ZpL9xWd")).toBe("Hq3ZpL9xWd");
    expect(inviteCodeFrom("  Tn7KbR2mVs \n")).toBe("Tn7KbR2mVs");
    expect(inviteCodeFrom("a_b-c_d-eF")).toBe("a_b-c_d-eF");
    // a link of a server whose name is sealed goes along whole, the key of its card included
    const sealed = `Yc5JfA8uQeAbCdEfGhIjKlMn.${"k".repeat(43)}`;
    expect(inviteCodeFrom(`https://chat.thecord.konradsystems.se/en/invite#${sealed}`)).toBe(sealed);
    expect(inviteCodeFrom("Yc5JfA8uQeAbCdEfGhIjKlMn.short")).toBeNull();
  });
  it("takes the code out of a full link in either language", () => {
    expect(inviteCodeFrom("https://thecord.konradsystems.se/invite/Hq3ZpL9xWd")).toBe("Hq3ZpL9xWd");
    expect(inviteCodeFrom("https://thecord.konradsystems.se/en/invite/Hq3ZpL9xWd")).toBe("Hq3ZpL9xWd");
    expect(inviteCodeFrom("thecord.konradsystems.se/invite/Hq3ZpL9xWd")).toBe("Hq3ZpL9xWd");
    expect(inviteCodeFrom("http://localhost:3110/invite/Hq3ZpL9xWd/")).toBe("Hq3ZpL9xWd");
    expect(inviteCodeFrom("/invite/Hq3ZpL9xWd?utm=x#top")).toBe("Hq3ZpL9xWd");
  });
  it("reads back what pathTo writes for a link of the first kind", () => {
    for (const lang of ["sv", "en"] as const) {
      expect(inviteCodeFrom(`https://example.test${pathTo(lang, "inviteLegacy", { code: "Yc5JfA8uQe" })}`)).toBe("Yc5JfA8uQe");
    }
  });
  it("reads the secret out of the fragment of a link of today, and reads back what inviteLink writes", () => {
    expect(inviteCodeFrom("https://thecord.konradsystems.se/invite#Yc5JfA8uQeAbCdEfGhIjKlMn")).toBe("Yc5JfA8uQeAbCdEfGhIjKlMn");
    expect(inviteCodeFrom("https://thecord.konradsystems.se/en/invite#Yc5JfA8uQe")).toBe("Yc5JfA8uQe");
    for (const lang of ["sv", "en"] as const) {
      expect(inviteCodeFrom(inviteLink("https://example.test", lang, "Yc5JfA8uQeAbCdEfGhIjKlMn"))).toBe("Yc5JfA8uQeAbCdEfGhIjKlMn");
    }
  });
  it("puts the secret only after the #, so a browser never sends it", () => {
    for (const lang of ["sv", "en"] as const) {
      const link = inviteLink("https://example.test", lang, "SECRET-secret_0123456789");
      expect(new URL(link).pathname).not.toContain("SECRET");
      expect(new URL(link).search).toBe("");
      expect(new URL(link).hash).toBe("#SECRET-secret_0123456789");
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
