// Layout rules the audit found wrong at 390 and 1440 px, read from the compiled stylesheet (no browser draws here).
import { describe, expect, it } from "vitest";
import { bodyOf } from "./compiled-css";

describe("search results", () => {
  it("are left-aligned and wrap on desktop as on a phone (a button centres and does not wrap by default)", () => {
    for (const width of [1440, 390] as const) {
      const hit = bodyOf(".search-hit", width);
      expect(hit, `${width} px`).toMatch(/align-items:\s*stretch/);
      expect(hit, `${width} px`).toMatch(/justify-content:\s*flex-start/);
      expect(hit, `${width} px`).toMatch(/white-space:\s*normal/);
      expect(hit, `${width} px`).toMatch(/text-align:\s*left/);
    }
  });
});
