// An address that matches no route is answered by src/app/global-not-found.tsx, which Next sends as finished HTML with
// status 404. It takes the language from the address (the pathname the proxy copies into a header) and draws the site
// frame around the 404 text of that language alone. A catch-all page that throws notFound() would give Next's empty
// error shell instead, so none may exist.
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { PATH_HEADER, withPath } from "@/site/request-path";
import { dictionary } from "@/i18n/dictionary";

let path: string | null = null;

vi.mock("next/headers", () => ({
  headers: async () => new Headers(path === null ? {} : { [PATH_HEADER]: path }),
}));
vi.mock("@/styles/theme.scss", () => ({}));
vi.mock("@/site/fonts", () => ({ fontClasses: "fonts" }));
vi.mock("@/site/AppShell", () => ({
  default: ({ lang, children }: { lang: string; children: ReactNode }) => (
    <html lang={lang}>
      <body>
        <header>frame</header>
        <main>{children}</main>
        <footer>frame</footer>
      </body>
    </html>
  ),
}));

const { default: GlobalNotFound, generateMetadata } = await import("@/app/global-not-found");

const render = async (at: string | null) => {
  path = at;
  return renderToStaticMarkup(await GlobalNotFound());
};

describe("an address that matches no route", () => {
  beforeEach(() => {
    path = null;
  });

  it("is answered in Swedish, inside the frame, for an address at the root", async () => {
    const html = await render("/finns-inte");
    expect(html).toContain('<html lang="sv"');
    expect(html).toContain("<header>");
    expect(html).toContain("<footer>");
    expect(html).toContain(dictionary.sv.notFound.text);
    expect(html).not.toContain(dictionary.en.notFound.text);
  });

  it("is answered in English, inside the frame, for an address under /en", async () => {
    for (const at of ["/en/does-not-exist", "/en"]) {
      const html = await render(at);
      expect(html, at).toContain('<html lang="en"');
      expect(html, at).toContain("<header>");
      expect(html, at).toContain(dictionary.en.notFound.text);
      expect(html, at).not.toContain(dictionary.sv.notFound.text);
    }
  });

  it("does not take /english as English", async () => {
    expect(await render("/english")).toContain('<html lang="sv"');
  });

  it("gets a title in the language of the address", async () => {
    path = "/en/nope";
    expect((await generateMetadata()).title).toBe(`${dictionary.en.notFound.title} · TheCord`);
    path = "/nope";
    expect((await generateMetadata()).title).toBe(`${dictionary.sv.notFound.title} · TheCord`);
  });

  it("shows both languages, without the frame, for an address under /api", async () => {
    const html = await render("/api/nope");
    expect(html).not.toContain("<header>");
    expect(html).toContain(dictionary.en.notFound.text);
    expect(html).toContain(dictionary.sv.notFound.text);
  });

  it("falls back to Swedish when the proxy did not pass the address", async () => {
    expect(await render(null)).toContain('<html lang="sv"');
  });
});

describe("the pathname header", () => {
  it("is set on a copy and replaces a value the client sent", () => {
    const original = new Headers({ [PATH_HEADER]: "/en/spoofed", accept: "text/html" });
    const copy = withPath(original, "/finns-inte");
    expect(copy.get(PATH_HEADER)).toBe("/finns-inte");
    expect(copy.get("accept")).toBe("text/html");
    expect(original.get(PATH_HEADER)).toBe("/en/spoofed");
  });
});

describe("the route tree", () => {
  it("has no catch-all page, which would give the error shell instead of HTML", () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith("[...") || entry.name.startsWith("[[...")) found.push(join(dir, entry.name));
        else walk(join(dir, entry.name));
      }
    };
    walk(join(process.cwd(), "src/app"));
    expect(found).toEqual([]);
    expect(existsSync(join(process.cwd(), "src/app/global-not-found.tsx"))).toBe(true);
  });
});
