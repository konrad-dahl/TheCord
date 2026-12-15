// A link styled as a button (a.btn) must keep its variant's text colour and no underline on hover: the global
// a:hover rule (specificity 0,1,1) beats a bare .btn colour (0,1,0), so every .btn hover rule that is the
// variant's own has to set its colour itself.
import { describe, expect, it } from "vitest";
import { bodyOf, rules } from "./compiled-css";

const hoverRules = rules.filter((r) => r.media === "" && r.selector.split(",").some((s) => /^\.btn[\w.-]*:hover$/.test(s.trim())));

describe("a link styled as a button, hovered", () => {
  it("finds the hover rule of every variant", () => {
    const selectors = hoverRules.flatMap((r) => r.selector.split(",").map((s) => s.trim()));
    for (const v of [".btn", ".btn.btn-primary", ".btn.btn-secondary", ".btn.btn-ghost", ".btn.btn-danger", ".btn.btn-danger-quiet", ".btn.btn-danger-outline"]) {
      expect(selectors, v).toContain(`${v}:hover`);
    }
  });

  it("gives every variant's hover rule its own text colour", () => {
    for (const r of hoverRules) {
      if (/^\s*text-decoration:\s*none;?\s*$/.test(r.body)) continue;
      expect(r.body, r.selector).toMatch(/(?:^|[;\s])color:/);
    }
  });

  it("shows no underline on hover, with a rule that beats a:hover", () => {
    expect(bodyOf(".btn:hover")).toContain("text-decoration: none");
    expect(bodyOf("a:hover")).toContain("underline");
  });

  it("keeps the dark ink on the primary and danger backgrounds", () => {
    expect(bodyOf(".btn:hover")).toContain("color: var(--color-accent-ink)");
    expect(bodyOf(".btn.btn-danger:hover")).toContain("color: var(--color-accent-ink)");
  });
});
