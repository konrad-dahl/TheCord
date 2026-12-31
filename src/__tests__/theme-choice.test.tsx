// The choice of a light or a dark TheCord: it changes the page at once, a cookie keeps it, and the page and the chat's shell both have it
// before anything is drawn.
import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ThemeChoice from "@/components/settings/ThemeChoice";
import { I18nProvider } from "@/i18n/I18nProvider";
import { themeOf, viewportFor, type Theme } from "@/site/theme";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const html = document.documentElement;
/** The chat shell's script, run as the browser runs it. */
const boot = () => new Function(readFileSync(path.resolve(process.cwd(), "src/chat-client/theme-boot.js"), "utf8"))();
let root: Root;
let container: HTMLDivElement;

const show = (initial: Theme | null) =>
  act(async () =>
    root.render(
      <I18nProvider lang="en">
        <ThemeChoice initial={initial} />
      </I18nProvider>,
    ),
  );
const option = (value: string) => container.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
const pick = (value: string) => act(async () => option(value).click());

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  html.removeAttribute("data-theme");
  document.cookie = "theme=; Max-Age=0; Path=/";
});

describe("the choice in Settings", () => {
  it("starts on what the page was drawn with, and on the device without a choice", async () => {
    await show(null);
    expect(option("device").checked).toBe(true);
    await act(async () => root.unmount());
    root = createRoot(container);
    await show("dark");
    expect(option("dark").checked).toBe(true);
  });

  it("changes the page at once and is kept in a cookie, and going back to the device takes both away", async () => {
    await show(null);
    await pick("dark");
    expect(html.getAttribute("data-theme")).toBe("dark");
    expect(themeOf(document.cookie)).toBe("dark");
    await pick("light");
    expect(html.getAttribute("data-theme")).toBe("light");
    expect(themeOf(document.cookie)).toBe("light");
    await pick("device");
    expect(html.hasAttribute("data-theme")).toBe(false);
    expect(document.cookie).not.toContain("theme");
  });
});

describe("before anything is drawn", () => {
  it("the chat's shell puts the choice on the page, and nothing for a cookie that is none", () => {
    boot();
    expect(html.hasAttribute("data-theme")).toBe(false);
    for (const bad of ["blue", "darker"]) {
      document.cookie = `theme=${bad}; Path=/`;
      boot();
      expect(html.hasAttribute("data-theme"), bad).toBe(false);
    }
    document.cookie = "theme=dark; Path=/";
    boot();
    expect(html.getAttribute("data-theme")).toBe("dark");
  });

  it("the browser's bar takes the chosen ground, or one per version of the device", () => {
    expect(viewportFor("dark").themeColor).toBe("#24211e");
    expect(viewportFor(null).themeColor).toHaveLength(2);
  });
});
