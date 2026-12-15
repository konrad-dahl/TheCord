// The phone rules of the block and report forms, read from the stylesheet: a field keeps 16 px so the phone does not zoom
// in on it, a button keeps a 44 px target, and the member list's button is there without a hover.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const scss = readFileSync(join(__dirname, "../styles/theme.scss"), "utf8");

describe("the stylesheet of the block and report forms", () => {
  it("keeps the new forms' fields at 16 px and their buttons at 44 px on a phone", () => {
    const phone = scss.slice(scss.lastIndexOf("@media (width <= 768px) {"));
    expect(phone).toMatch(/\.btn\.member-safety-toggle \{\s*width: 44px;\s*height: 44px;/);
    expect(phone).toMatch(/\.has-panels \.safety-form :is\(button, input, select\)[^{]*\{\s*min-height: 44px/);
    expect(phone).toMatch(/\.safety-field :is\(input, select\) \{\s*font-size: 16px;/);
  });

  it("shows the member's button on hover and focus, and always where there is no hover", () => {
    const rule = scss.match(/\.member-safety-toggle \{[\s\S]*?\n\}/)![0];
    expect(rule).toMatch(/opacity: 0;/);
    expect(rule).toMatch(/\.member-item:focus-within &/);
    expect(rule).toMatch(/@media \(hover: none\) \{\s*opacity: 1;/);
  });
});
