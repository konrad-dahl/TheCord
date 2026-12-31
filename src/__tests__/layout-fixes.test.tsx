// Layout rules the audit found wrong at 390 and 1440 px, read from the compiled stylesheet (no browser draws here).
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { bodyOf, css } from "./compiled-css";
import TermsGate from "@/site/pages/TermsGate";

vi.mock("@/components/settings/GdprActions", () => ({ default: () => <div /> }));
vi.mock("@/components/auth/TermsAcceptance", () => ({ default: () => <form /> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));

/** The WCAG contrast ratio of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** A colour token's value in each theme, the light one first (theme.scss writes them in that order). */
const tokens = (name: string) => [...css.matchAll(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`, "g"))].slice(0, 2).map((m) => m[1]);

/** The token a rule's colour names, resolved. */
const coloursOf = (selector: string) => tokens(/color:\s*var\((--[\w-]+)\)/.exec(bodyOf(selector))![1]);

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

describe("the tag on one's own row in the members panel", () => {
  it("has a contrast of 4.5:1 or better on the surface of that row", () => {
    for (const theme of [0, 1]) expect(contrast(coloursOf(".member-you")[theme], tokens("--color-bg-tertiary")[theme])).toBeGreaterThanOrEqual(4.5);
  });

  it("also on the panel itself", () => {
    for (const theme of [0, 1]) expect(contrast(coloursOf(".member-you")[theme], tokens("--color-bg-primary")[theme])).toBeGreaterThanOrEqual(4.5);
  });
});

describe("a reply's quote", () => {
  it("draws a straight rule at its edge, the button that quotes a message and the note for a deleted original alike", () => {
    // Both carry the class; the button also gets the pill's rounded corners and 44 px height from the button rule unless the quote resets them
    const quote = bodyOf(".message-quote");
    expect(quote).toMatch(/border-left:\s*2px solid/);
    expect(quote).toMatch(/border-radius:\s*0/);
    expect(quote).toMatch(/min-height:\s*0/);
  });
});

describe("the terms gate", () => {
  it("is the second-factor card in a centred page, with the person's data tools under it in the same width", () => {
    const html = renderToStaticMarkup(<TermsGate lang="en" acceptedVersion={null} />);
    expect(html).toMatch(/class="sf-page terms-gate"/);
    expect(html).not.toContain("page-narrow");
    expect(html).toMatch(/class="terms-gate-stack"/);
    expect(html).toMatch(/class="sf-card"/);
    expect(html).toMatch(/class="terms-data"/);
    // The page centres what is in it, under the page's own top space and gutter
    expect(bodyOf(".sf-page", 1440)).toMatch(/justify-content:\s*center/);
    // The card and the data tools under it share one column
    expect(bodyOf(".terms-gate-stack", 1440)).toMatch(/max-width:\s*26rem/);
    expect(bodyOf(".terms-gate .sf-card", 1440)).toMatch(/max-width:\s*none/);
  });
});

describe("the image viewer", () => {
  it("has an opaque backdrop, so nothing of the chat shows behind the file name", () => {
    const backdrop = bodyOf(".viewer-backdrop", 1440);
    const colour = /background:\s*(rgba?\([^)]*\))/.exec(backdrop)![1];
    expect(colour).not.toMatch(/\/\s*0?\.\d+/);
    expect(colour).not.toMatch(/rgba\(.*,\s*0?\.\d+\)/);
    expect(backdrop).toMatch(/opacity:\s*1/);
  });
});
