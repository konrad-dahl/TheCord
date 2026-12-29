import { describe, expect, it } from "vitest";
import { isSignInPage, mountsClerk } from "@/site/clerk-scope";
import { pathTo, routes } from "@/site/routes";

const PUBLIC_PAGES = ["home", "privacy", "terms", "guidelines", "report", "accessibility", "notice", "licences", "about"] as const;

describe("where Clerk is mounted", () => {
  it("is not mounted for a visitor on any public page, in both languages", () => {
    for (const lang of ["sv", "en"] as const) {
      for (const key of PUBLIC_PAGES) {
        expect(mountsClerk({ hasSession: false, path: pathTo(lang, key) }), `${lang} ${key}`).toBe(false);
      }
    }
  });

  it("is not mounted for a visitor on an address that matches no page, the 404 included", () => {
    expect(mountsClerk({ hasSession: false, path: "/sw.js" })).toBe(false);
    expect(mountsClerk({ hasSession: false, path: "" })).toBe(false);
  });

  it("is mounted on the sign-in page and the invite page, in both languages, for a visitor", () => {
    expect(routes.sv.signIn).toBe("/logga-in");
    expect(routes.en.signIn).toBe("/en/sign-in");
    for (const lang of ["sv", "en"] as const) {
      expect(isSignInPage(pathTo(lang, "signIn"))).toBe(true);
      expect(mountsClerk({ hasSession: false, path: pathTo(lang, "invite") })).toBe(true);
    }
  });

  it("is mounted for a request that carries a session, whatever the page", () => {
    for (const lang of ["sv", "en"] as const) {
      for (const key of PUBLIC_PAGES) expect(mountsClerk({ hasSession: true, path: pathTo(lang, key) }), `${lang} ${key}`).toBe(true);
    }
    expect(mountsClerk({ hasSession: true, path: "/servers" })).toBe(true);
  });
});
