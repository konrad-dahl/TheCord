// What voice asks of the stylesheet on a phone, which no component test sees: every button in the room is a target a
// thumb finds, the list of people scrolls inside the panel and does not push the buttons off it, a long name is cut and
// does not push a button out of its row, the speaking ring only fades, and nothing animates every property.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const scss = readFileSync(resolve(process.cwd(), "src/styles/theme.scss"), "utf8");
const voiceStart = scss.indexOf("// Voice: a voice channel in the list");
const voiceEnd = scss.indexOf("// End of the voice styles", voiceStart);
if (voiceStart < 0 || voiceEnd < 0) throw new Error("the voice styles are not marked in theme.scss");
const voice = scss.slice(voiceStart, voiceEnd);

/** The body of the first rule that starts with `selector` in the voice part of the sheet. */
function rule(selector: string): string {
  const start = voice.indexOf(`\n${selector} {`);
  expect(start, `no rule for ${selector}`).toBeGreaterThan(-1);
  const open = voice.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < voice.length; i++) {
    if (voice[i] === "{") depth++;
    if (voice[i] === "}" && --depth === 0) return voice.slice(open + 1, i);
  }
  throw new Error(`unclosed rule for ${selector}`);
}

describe("the voice room on a phone", () => {
  const phone = voice.slice(voice.indexOf("@media (max-width: 768px) {"));
  const phoneBlock = phone.slice(0, phone.indexOf("\n}\n") + 3);

  it("keeps the room's buttons, the dock's and a moderator's at 44 px", () => {
    expect(phoneBlock).toMatch(/\.voice-controls \.btn,\s*\.voice-join,\s*\.voice-dock \.btn-icon,\s*\.voice-action \{\s*min-height: 44px/);
    expect(phoneBlock).toMatch(/\.voice-dock \.btn-icon,\s*\.voice-action \{\s*min-width: 44px/);
  });

  it("sets the move menu at 16 px, so the browser does not zoom the page when it opens", () => {
    expect(phoneBlock).toMatch(/\.voice-move \{[^}]*min-height: 44px;[^}]*font-size: 16px/);
  });

  it("keeps the buttons clear of the home indicator", () => {
    expect(phoneBlock).toMatch(/\.voice-footer \{[^}]*env\(safe-area-inset-bottom/);
  });
});

describe("the voice room's layout", () => {
  it("lets the list of people scroll and keeps the buttons under it in place", () => {
    expect(rule(".voice-body")).toMatch(/flex: 1;/);
    expect(rule(".voice-body")).toMatch(/min-height: 0;/);
    expect(rule(".voice-body")).toMatch(/overflow-y: auto;/);
    expect(rule(".voice-body")).toMatch(/overscroll-behavior: contain;/);
    expect(rule(".voice-footer")).toMatch(/flex-shrink: 0;/);
  });

  it("cuts a long name inside its row, and never squeezes a picture, a mark or a button", () => {
    const name = rule(".voice-member-name");
    expect(name).toMatch(/min-width: 0;/);
    expect(name).toMatch(/text-overflow: ellipsis;/);
    expect(name).toMatch(/white-space: nowrap;/);
    for (const selector of [".voice-avatar", ".voice-marks", ".voice-actions"]) expect(rule(selector), selector).toMatch(/flex-shrink: 0;/);
  });

  it("lets the row of a voice channel in the list wrap, so the people sit under the name", () => {
    expect(rule(".channel-item.is-voice")).toMatch(/flex-wrap: wrap;/);
    expect(rule(".voice-roster")).toMatch(/flex: 0 0 100%;/);
  });

  it("shows the speaking ring by a fade of opacity alone", () => {
    const avatar = rule(".voice-avatar");
    expect(avatar).toMatch(/transition: opacity 120ms var\(--ease-out\);/);
    expect(avatar).not.toMatch(/transition: all/);
  });

  it("animates no property by `all` anywhere in the voice styles", () => {
    expect(voice).not.toMatch(/transition:\s*all/);
  });

  it("has no hover state that changes anything: the one :hover keeps a link's underline off", () => {
    const hovers = [...voice.matchAll(/:hover \{([^}]*)\}/g)].map((match) => match[1].trim());
    expect(hovers).toEqual(["text-decoration: none;"]);
  });
});
