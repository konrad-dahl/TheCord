// The chat page's side of the build pin: it registers the worker, shows what the worker says, and presses the worker's button
// for the person. Nothing here is checked on a timer: the page acts on a message or a click.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BuildGuard from "@/components/chat/BuildGuard";
import { I18nProvider } from "@/i18n/I18nProvider";
import { getBuildPin, setBuildPinFrom } from "@/lib/build-pin";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeWorkerContainer extends EventTarget {
  controller = { postMessage: vi.fn() };
  register = vi.fn(async () => ({}));
  ready = Promise.resolve({});
  say(data: unknown) {
    this.dispatchEvent(Object.assign(new Event("message"), { data }));
  }
}

let container: HTMLDivElement;
let root: Root;
let worker: FakeWorkerContainer;
const reload = vi.fn();

beforeEach(() => {
  worker = new FakeWorkerContainer();
  Object.defineProperty(navigator, "serviceWorker", { value: worker, configurable: true });
  Object.defineProperty(window, "location", { value: { ...window.location, reload }, configurable: true });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  setBuildPinFrom(null);
  act(() => root.unmount());
  container.remove();
  reload.mockClear();
});

async function show(lang: "en" | "sv" = "en") {
  await act(async () => {
    root.render(
      <I18nProvider lang={lang}>
        <BuildGuard />
      </I18nProvider>,
    );
  });
}
const say = (data: unknown) => act(() => worker.say(data));

describe("BuildGuard", () => {
  it("hands the pinned build to the page's groups: the sequence, the manifest's hash and the key's, from the worker's message", async () => {
    await show();
    const pin = { sequence: 12, hash: "sha384-" + "A".repeat(64), key: "sha384-" + "B".repeat(64) };
    await say({ type: "thecord-build", state: "pinned", ...pin });
    expect(getBuildPin()).toEqual(pin);
    // While an update waits the pinned build is still the one that runs
    await say({ type: "thecord-build", state: "update", ...pin });
    expect(getBuildPin()).toEqual(pin);
    // A browser that could not check the signature pins nothing, and reports nothing
    await say({ type: "thecord-build", state: "unverified", sequence: null, hash: null, key: null });
    expect(getBuildPin()).toBeNull();
  });

  it("registers the worker and asks it where the build stands, and shows nothing while the build is the pinned one", async () => {
    await show();
    expect(worker.register).toHaveBeenCalledWith("/chat-sw.js");
    expect(worker.controller.postMessage).toHaveBeenCalledWith({ type: "thecord-build-status" });
    await say({ type: "thecord-build", state: "pinned", sequence: 1 });
    expect(container.innerHTML).toBe("");
  });

  it("asks the person before a new signed build, naming what the web version does not protect against", async () => {
    await show();
    await say({ type: "thecord-build", state: "update", sequence: 1 });
    expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(container.textContent).toContain("A new version of TheCord is ready");
    expect(container.textContent).toContain("A person who controls our web server can ship altered code to the web client");
    expect(reload).not.toHaveBeenCalled();
  });

  it("presses the worker's accept and reloads only when the worker says the new manifest is pinned", async () => {
    await show();
    await say({ type: "thecord-build", state: "update", sequence: 1 });
    await act(async () => container.querySelector("button")!.click());
    expect(worker.controller.postMessage).toHaveBeenCalledWith({ type: "thecord-build-accept" });
    expect(reload).not.toHaveBeenCalled();
    expect(container.querySelector("button")!.disabled).toBe(true);
    await say({ type: "thecord-build", state: "pinned", sequence: 2 });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("says a refused build was refused, as an alert with no button", async () => {
    await show();
    await say({ type: "thecord-build", state: "refused", sequence: 1 });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("This version of TheCord was refused");
    expect(container.querySelector("button")).toBeNull();
  });

  it("says in Swedish what it says in English, and notes a browser that cannot check the signature", async () => {
    await show("sv");
    await say({ type: "thecord-build", state: "unverified", sequence: null });
    expect(container.textContent).toContain("kunde inte kontrollera signaturen");
  });

  it("does nothing in a browser with no service workers", async () => {
    Object.defineProperty(navigator, "serviceWorker", { value: undefined, configurable: true });
    // "serviceWorker" in navigator stays true for a defined key, so the property is removed instead
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    await show();
    expect(container.innerHTML).toBe("");
  });
});
