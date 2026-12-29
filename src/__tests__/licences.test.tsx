// The licence texts that travel with what TheCord hands out: the committed files under public/, the page that lists them in both
// languages, and the footer's link to that page.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Footer from "@/components/Footer";
import { I18nProvider } from "@/i18n/I18nProvider";
import LicencesPage, { FONT_LICENCES, NPM_LICENCES, WASM_LICENCES } from "@/site/pages/LicencesPage";
import { pathTo } from "@/site/routes";
import pkg from "../../package.json";

const root = path.join(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const langs = ["sv", "en"] as const;

describe("the committed licence texts", () => {
  // A section is a heading between two rules ("name version (licence)") and the texts after it, up to the next heading
  const parts = read(`public${NPM_LICENCES}`).split(/\n={78}\n(\S+ \S+) \(.*\)\n={78}\n/);
  const sections = new Map<string, string>();
  for (let i = 1; i < parts.length; i += 2) sections.set(parts[i], parts[i + 1].trim());

  it("holds the installed version of every package the app depends on (the maintainer's own module has no licence)", () => {
    for (const name of Object.keys(pkg.dependencies).filter((n) => n !== "@konrad-dahl/clerk-kit")) {
      const { version } = JSON.parse(read(`node_modules/${name}/package.json`)) as { version: string };
      expect(sections.has(`${name} ${version}`), `${name} ${version}`).toBe(true);
    }
  });

  it("has a text under every heading, the ones written by hand included (the image library's binary is on our server only)", () => {
    const empty = [...sections].filter(([, text]) => !text).map(([heading]) => heading);
    expect(empty).toEqual(["@img/sharp-libvips-linux-x64 1.3.4"]);
  });

  it("holds the texts of the Rust crates in the WebAssembly module, the same file beside the module and among the public files", () => {
    const html = read(`public${WASM_LICENCES}`);
    expect(read("src/lib/e2ee/wasm/THIRD_PARTY_LICENSES.html")).toBe(html);
    // The sentence the Mozilla Public License asks for is the one the notices hold
    const sentence = read("THIRD_PARTY_NOTICES.md").split("\n").find((line) => line.startsWith("The WebAssembly module includes hpke-rs"));
    expect(sentence).toBeDefined();
    expect(html).toContain(sentence);
    for (const crate of ["hpke-rs", "hpke-rs-crypto", "hpke-rs-libcrux"]) expect(html).toContain(`>${crate} 0.7.0<`);
    expect(html).toContain("Mozilla Public License Version 2.0");
  });

  it.each(["SchibstedGrotesk", "JetBrainsMono"])("has the licence of %s beside the typeface and among the public files", (font) => {
    expect(existsSync(path.join(root, `src/fonts/${font}.woff2`))).toBe(true);
    const text = read(`src/fonts/${font}-OFL.txt`);
    expect(text).toContain("SIL OPEN FONT LICENSE Version 1.1");
    expect(text).toMatch(/^Copyright /);
    expect(read(`public/${font}-OFL.txt`)).toBe(text);
  });
});

describe("the way to them", () => {
  it.each(langs)("lists only files that are served, in %s", (lang) => {
    const html = renderToStaticMarkup(<LicencesPage lang={lang} />);
    for (const file of [NPM_LICENCES, WASM_LICENCES, ...FONT_LICENCES.map((font) => font.file)]) {
      expect(html).toContain(`href="${file}"`);
      expect(existsSync(path.join(root, `public${file}`)), file).toBe(true);
    }
  });

  it.each([
    ["sv", "Licenser"],
    ["en", "Licences"],
  ] as const)("is linked from the footer in %s", (lang, label) => {
    const html = renderToStaticMarkup(
      <I18nProvider lang={lang}>
        <Footer signedIn={false} />
      </I18nProvider>,
    );
    expect(html).toMatch(new RegExp(`href="${pathTo(lang, "licences")}"[^>]*>${label}<`));
  });
});
