// The look of the app: three visual directions (docs/design-directions.md) a cookie switches between. With no cookie, or
// a value that is not one of the three, there is no look and the app is drawn exactly as the theme draws it.

export const LOOKS = ["a", "b", "c"] as const;
export type Look = (typeof LOOKS)[number];

/** The cookie that holds the look: `look=a`, `look=b` or `look=c`. */
export const LOOK_COOKIE = "look";

/** The cookie's value as a look, or null for no cookie and for anything else. */
export function parseLook(value: string | null | undefined): Look | null {
  return LOOKS.find((look) => look === value) ?? null;
}

/** The browser bar's colour for each look: the colour at the very top of its page, as the default's is. */
export const LOOK_THEME_COLOR: Record<Look, string> = {
  a: "#f8f5ee",
  b: "#0e1013",
  c: "#eef0fb",
};
