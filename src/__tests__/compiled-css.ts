// The compiled stylesheet cut into flat rules, for the tests that read what the styles say (no browser draws here).
import { resolve } from "node:path";
import { compile } from "sass";

export interface Rule {
  media: string;
  selector: string;
  body: string;
}

/** The compiled stylesheet as flat rules, each with the @media query it sits in ("" for none). */
export function rulesOf(css: string): Rule[] {
  const rules: Rule[] = [];
  const walk = (text: string, media: string) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open === -1) break;
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") depth--;
        j++;
      }
      const head = text.slice(i, open).trim();
      const body = text.slice(open + 1, j - 1);
      if (head.startsWith("@media")) walk(body, head.replace(/^@media\s*/, ""));
      else if (!head.startsWith("@")) rules.push({ media, selector: head, body });
      i = j;
    }
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ""), "");
  return rules;
}

export const css = compile(resolve(process.cwd(), "src/styles/theme.scss")).css;
export const rules = rulesOf(css);

/** Rules that apply at 390 px: no query, or a max-width of 390 px or more. */
export const atPhone = (rule: Rule) => {
  if (rule.media === "") return true;
  const max = /^\(max-width:\s*(\d+)px\)$/.exec(rule.media);
  return max !== null && Number(max[1]) >= 390;
};

/** The body of the rules for exactly this selector that apply at the width (390 px by default; 1440 px takes only rules with no query). */
export function bodyOf(selector: string, width: 390 | 1440 = 390): string {
  return rules
    .filter((r) => (width === 1440 ? r.media === "" : atPhone(r)))
    .filter((r) => r.selector.split(",").map((s) => s.trim()).includes(selector))
    .map((r) => r.body)
    .join(";");
}

/** The last px value a property is given for this selector at 390 px. */
export function pixels(selector: string, property: string): number | undefined {
  let found: number | undefined;
  for (const rule of rules) {
    if (!atPhone(rule) || !rule.selector.split(",").map((s) => s.trim()).includes(selector)) continue;
    const match = new RegExp(`(?:^|;|\\s)${property}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(rule.body);
    if (match) found = Number(match[1]);
  }
  return found;
}
