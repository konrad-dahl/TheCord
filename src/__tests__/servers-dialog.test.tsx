// The dialogs for creating and joining a server are one native dialog: opened as a modal, closed from Cancel, the veil and
// Escape, and closed before its content goes, which is what lets a browser give the focus back. jsdom has no showModal, so
// the two methods are stood in for here.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServersList from "@/components/ServersList";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary } from "@/i18n/dictionary";
import { css } from "./compiled-css";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const t = dictionary.en;
const proto = HTMLDialogElement.prototype;
const before = { showModal: proto.showModal, close: proto.close };
let container: HTMLDivElement;
let root: Root;
let contentAtClose: boolean | null;

beforeEach(() => {
  contentAtClose = null;
  proto.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  proto.close = vi.fn(function (this: HTMLDialogElement) {
    contentAtClose = this.querySelector(".modal") !== null;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <I18nProvider lang="en">
        <ServersList initialServers={[]} firstName="Me" />
      </I18nProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Object.assign(proto, before);
});

const dialog = () => container.querySelector("dialog")!;
const press = (text: string, within: ParentNode = container) =>
  act(() => [...within.querySelectorAll("button")].find((b) => b.textContent === text)!.click());

describe("the dialog for creating a server", () => {
  it("opens as a modal, with its title as its name", () => {
    expect(dialog().open).toBe(false);
    press(t.servers.createFirst);
    expect(proto.showModal).toHaveBeenCalledTimes(1);
    expect(dialog().open).toBe(true);
    expect(document.getElementById(dialog().getAttribute("aria-labelledby")!)?.textContent).toBe(t.servers.createTitle);
  });

  it.each([
    ["Cancel", () => press(t.common.cancel, dialog())],
    ["the veil", () => act(() => dialog().querySelector<HTMLElement>(".modal-backdrop")!.click())],
  ])("closes from %s, before its content goes, and opens again", (_, close) => {
    press(t.servers.createFirst);
    close();
    expect(contentAtClose).toBe(true);
    expect(dialog().open).toBe(false);
    expect(dialog().childElementCount).toBe(0);
    press(t.servers.createFirst);
    expect(proto.showModal).toHaveBeenCalledTimes(2);
  });

  it("stays open on a press inside the card, and empties itself when the browser closes it on Escape", () => {
    press(t.servers.createFirst);
    act(() => dialog().querySelector<HTMLElement>(".modal")!.click());
    expect(dialog().open).toBe(true);
    act(() => dialog().close());
    expect(dialog().childElementCount).toBe(0);
  });
});

it("sizes text from what the reader set in the browser, never from a fixed size on the root", () => {
  const roots = [...css.matchAll(/(?:^|\n)\s*(?:html|:root)\s*\{([^}]*)\}/g)].flatMap((m) => m[1].match(/(?<![\w-])font-size:\s*[^;]+/g) ?? []);
  expect(roots).toEqual(["font-size: 100%", "font-size: 87.5%"]);
});
