// The moderation actions on a phone. The members take the third panel of the phone layout (390 px wide), and the actions
// open under the person's row in it: the stylesheet must make each button and field a 44 px target, keep the fields at
// 16 px so the browser does not zoom the page when one takes the focus, and let the length and the reason take the width.
// A component test sees none of that, so the rules are read from the stylesheet and the markup they hold is rendered.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MembersList from "@/components/chat/MembersList";
import { PresenceProvider } from "@/components/chat/PresenceContext";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));

const scss = readFileSync(resolve(process.cwd(), "src/styles/theme.scss"), "utf8");

/** The body of the rule that starts with `selector` inside the first phone block that holds it, up to its matching brace. */
function phoneRule(selector: string): string {
  const media = [...scss.matchAll(/@media \(max-width: 768px\) \{/g)].map((m) => m.index!);
  for (const start of media) {
    const open = scss.indexOf("{", start);
    let depth = 0;
    let end = scss.length;
    for (let i = open; i < scss.length; i++) {
      if (scss[i] === "{") depth++;
      if (scss[i] === "}" && --depth === 0) {
        end = i;
        break;
      }
    }
    const block = scss.slice(open + 1, end);
    const at = block.indexOf(selector);
    if (at === -1) continue;
    const ruleOpen = block.indexOf("{", at);
    const ruleClose = block.indexOf("}", ruleOpen);
    return block.slice(ruleOpen + 1, ruleClose);
  }
  throw new Error(`no phone rule for ${selector}`);
}

describe("the member sheet's stylesheet at 768 px and below", () => {
  it("makes every button, field and length in the sheet a 44 px target", () => {
    expect(phoneRule("  .has-panels .member-actions :is(button, input, select) {")).toMatch(/min-height: 44px;/);
  });

  it("keeps the fields at 16 px, so a focus does not zoom the page", () => {
    expect(phoneRule("  .has-panels .member-actions :is(input, select) {")).toMatch(/font-size: 16px;/);
    expect(phoneRule("  .has-panels .message-remove-form input {")).toMatch(/font-size: 16px;/);
    expect(phoneRule("  .has-panels .message-remove-form input {")).toMatch(/min-height: 44px;/);
  });

  it("lets the actions share the row and the form's buttons wrap, never run off the 390 px sheet", () => {
    expect(phoneRule("  .has-panels .member-moderation > .btn {")).toMatch(/flex: 1 1 auto;/);
    expect(phoneRule("  .has-panels .member-form-actions > .btn {")).toMatch(/flex: 1 1 8rem;/);
    expect(phoneRule("  .has-panels .message-remove-actions > .btn {")).toMatch(/min-height: 44px;/);
    // The rows wrap and the form fields are the sheet's width, as set outside the phone block
    expect(scss).toMatch(/\.member-moderation \{[^}]*flex-wrap: wrap;/);
    expect(scss).toMatch(/\.member-form-actions \{[^}]*flex-wrap: wrap;/);
    expect(scss).toMatch(/\.member-form-field \{[\s\S]*?input,\s*select \{\s*width: 100%;\s*min-width: 0;/);
  });

  it("starts the actions at the sheet's edge", () => {
    expect(phoneRule("  .has-panels .member-actions {")).toMatch(/padding: 0 var\(--space-sm\) var\(--space-md\);/);
  });
});

describe("the markup those rules hold", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const members = [
    { id: "m1", role: "OWNER" as const, user: { id: "u1", name: "Alice" } },
    { id: "m2", role: "GUEST" as const, user: { id: "u2", name: "Bob" } },
  ];
  const click = (target: Element | null) => act(async () => void target!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));

  it("puts the buttons and the form, with its length, reason and buttons, inside the member's own actions", async () => {
    await act(async () =>
      root.render(
        <I18nProvider lang="en">
          <DebugProvider>
            <PresenceProvider>
              <MembersList members={members} currentUserId="u1" currentUserRole="OWNER" serverId="s1" />
            </PresenceProvider>
          </DebugProvider>
        </I18nProvider>,
      ),
    );
    const row = [...container.querySelectorAll(".member-item")].find((i) => i.querySelector(".member-name")!.textContent === "Bob")!;
    await click(row.querySelector(".member-row"));

    const actions = row.querySelector(".member-actions")!;
    expect(actions.querySelectorAll(".member-moderation > button.btn")).toHaveLength(3);

    await click([...actions.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Time out")!);
    expect(actions.querySelector(".member-form select")).not.toBeNull();
    expect(actions.querySelector(".member-form input[type=text]")).not.toBeNull();
    expect(actions.querySelectorAll(".member-form-actions > button.btn")).toHaveLength(2);
    // Every one of them is a direct child of the sheet's rows the rules name, and none is hidden away
    expect(actions.querySelector(".member-form")!.getAttribute("hidden")).toBeNull();
  });
});
