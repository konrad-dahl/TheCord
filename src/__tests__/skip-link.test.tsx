// The skip link takes the focus to the page's content and leaves the address alone.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import SkipLink from "@/components/SkipLink";
import { I18nProvider } from "@/i18n/I18nProvider";
import { MAIN_ID } from "@/lib/main-content";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe.each([["en", "Skip to content"], ["sv", "Hoppa till innehållet"]] as const)("the skip link (%s)", (lang, label) => {
  it("moves the focus to <main> without touching the fragment an invite link keeps its key in", () => {
    window.location.hash = "#key";
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    act(() =>
      root.render(
        <I18nProvider lang={lang}>
          <SkipLink />
          <main id={MAIN_ID} tabIndex={-1} />
        </I18nProvider>,
      ),
    );
    const link = container.querySelector("a")!;
    expect(link.textContent).toBe(label);
    act(() => link.click());
    expect(document.activeElement).toBe(container.querySelector("main"));
    expect(window.location.hash).toBe("#key");
    act(() => root.unmount());
    container.remove();
  });
});
