// An unknown address answers the 404 page inside the site frame, in the language of the address: each language group has
// a catch-all page that throws notFound(), and the not-found page of that group shows its own language only.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import UnmatchedEn from "@/app/(site)/en/[...slug]/page";
import UnmatchedSv from "@/app/(site-sv)/[...slug]/page";
import NotFoundEn from "@/app/(site)/not-found";
import NotFoundSv from "@/app/(site-sv)/not-found";

const digest = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as { digest?: string }).digest;
  }
};

describe("an address that matches no page", () => {
  it("is answered by a catch-all inside the English layout under /en", () => {
    expect(digest(UnmatchedEn)).toMatch(/404/);
  });

  it("is answered by a catch-all inside the Swedish layout at the root", () => {
    expect(digest(UnmatchedSv)).toMatch(/404/);
  });

  it("sits in the two language groups, so each layout draws its header, footer and html lang around it", () => {
    for (const path of ["src/app/(site)/en/[...slug]/page.tsx", "src/app/(site-sv)/[...slug]/page.tsx"]) {
      expect(existsSync(join(process.cwd(), path)), path).toBe(true);
    }
    expect(readFileSync(join(process.cwd(), "src/app/(site)/layout.tsx"), "utf8")).toContain('lang="en"');
    expect(readFileSync(join(process.cwd(), "src/app/(site-sv)/layout.tsx"), "utf8")).toContain('lang="sv"');
  });

  it("shows the language of the group alone", () => {
    const en = renderToStaticMarkup(<NotFoundEn />);
    const sv = renderToStaticMarkup(<NotFoundSv />);
    expect(en).toContain('lang="en"');
    expect(en).not.toContain('lang="sv"');
    expect(sv).toContain('lang="sv"');
    expect(sv).not.toContain('lang="en"');
  });
});
