// The chat pages' account of the pinned build: sequence, commit, key fingerprint, the links outside the server and the
// comparison of the pinned key with the README's.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import BuildInfo from "@/components/chat/BuildInfo";
import { I18nProvider } from "@/i18n/I18nProvider";
import { BUILD_VERIFICATION_URL, README_BUILD_KEY } from "@/lib/build-key";
import { setBuildPinFrom } from "@/lib/build-pin";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fingerprint = (key: string) => "sha384-" + createHash("sha384").update(key).digest("base64");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => setBuildPinFrom(null));
  act(() => root.unmount());
  container.remove();
});

async function show(lang: "en" | "sv" = "en") {
  await act(async () => {
    root.render(
      <I18nProvider lang={lang}>
        <BuildInfo />
      </I18nProvider>,
    );
  });
}
const pin = (publicKey: string) => act(() => setBuildPinFrom({ sequence: 1700000000, hash: "sha384-m", key: fingerprint(publicKey), commit: COMMIT, publicKey }));

describe("the README's key", () => {
  it("is the one the pages compare with, and its fingerprint is printed beside it", () => {
    const readme = readFileSync("README.md", "utf8");
    expect(readme).toContain("```\n" + README_BUILD_KEY + "\n```");
    expect(readme).toContain(fingerprint(README_BUILD_KEY));
  });
});

describe("BuildInfo", () => {
  it("shows nothing while no build is pinned", async () => {
    await show();
    expect(container.innerHTML).toBe("");
  });

  it("shows the sequence, the commit and the fingerprint, with the README's copy and the verification page", async () => {
    await show();
    await pin(README_BUILD_KEY);
    expect(container.querySelector("[data-build-info-sequence]")?.textContent).toBe("1700000000");
    expect(container.querySelector("[data-build-info-commit]")?.textContent).toBe(COMMIT);
    expect(container.querySelector("[data-build-info-fingerprint]")?.textContent).toBe(fingerprint(README_BUILD_KEY));
    expect(container.querySelector("summary")?.textContent).toBe("Signed build");
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain(BUILD_VERIFICATION_URL);
    expect(hrefs.some((h) => h?.startsWith("https://github.com/konrad-dahl/TheCord#"))).toBe(true);
    expect(container.querySelector("[data-build-info-result]")).toBeNull();
  });

  it("is a button that opens a panel, and Escape or a press beside it closes the panel again", async () => {
    await show();
    await pin(README_BUILD_KEY);
    const box = container.querySelector("details")!;
    expect(box.open).toBe(false);
    box.open = true;
    await act(async () => void box.querySelector("a")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(box.open).toBe(false);
    expect(document.activeElement).toBe(box.querySelector("summary"));
    box.open = true;
    await act(async () => void box.querySelector("dl")!.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(box.open).toBe(true);
    await act(async () => void document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(box.open).toBe(false);
  });

  it("confirms a pinned key that is the README's", async () => {
    await show();
    await pin(README_BUILD_KEY);
    await act(async () => container.querySelector("button")!.click());
    expect(container.querySelector('[data-build-info-result="match"]')).not.toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("warns when the pinned key is not the README's", async () => {
    await show();
    await pin("MCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
    await act(async () => container.querySelector("button")!.click());
    const alert = container.querySelector('[role="alert"][data-build-info-result="mismatch"]');
    expect(alert?.textContent).toContain("The pinned key is not the README's key.");
  });

  it("offers no comparison when the worker did not send the key", async () => {
    await show();
    await act(() => setBuildPinFrom({ sequence: 5, hash: "sha384-m", key: "sha384-k" }));
    expect(container.querySelector("button")).toBeNull();
    expect(container.querySelector("[data-build-info-commit]")?.textContent).toContain("no commit");
  });

  it("speaks Swedish", async () => {
    await show("sv");
    await pin("MCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
    expect(container.querySelector("summary")?.textContent).toContain("Signerad version");
    await act(async () => container.querySelector("button")!.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Den fästa nyckeln är inte nyckeln i README.");
  });
});
