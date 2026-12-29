// The deletion section of the settings and the terms screen: the sign-in is said to be shared, with the other sites named,
// there are two deletions with a confirmation each, and deleting only the data signs the browser out through Clerk.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GdprActions from "@/components/settings/GdprActions";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import { pathTo } from "@/site/routes";

const clerk = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_AUTH_MODE = "clerk";
  return { signOut: vi.fn(async () => {}) };
});
vi.mock("@clerk/nextjs", () => ({ useClerk: () => clerk }));

let container: HTMLDivElement;
let root: Root;
const request = vi.fn<typeof fetch>();

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  request.mockReset().mockResolvedValue(new Response("{}", { status: 200 }));
  clerk.signOut.mockClear();
  vi.stubGlobal("fetch", request);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = (lang: Lang) =>
  act(() =>
    root.render(
      <I18nProvider lang={lang}>
        <GdprActions />
      </I18nProvider>,
    ),
  );
const button = (name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
const press = (name: string) => act(async () => button(name)!.click());

describe.each(["en", "sv"] as const)("the deletion section (%s)", (lang) => {
  const t = dictionary[lang].settings;

  it("says the sign-in is shared and names the other sites", () => {
    render(lang);
    for (const name of ["TheCord", "Volonto", "Dial-In", "Drone Delights"]) expect(t.deleteShared).toContain(name);
    expect(container.textContent).toContain(t.deleteShared);
    expect(container.textContent).not.toMatch(/—/);
  });

  it("asks for each deletion's own confirmation, one at a time, and sends nothing until then", async () => {
    render(lang);
    await press(t.deleteDataButton);
    expect(button(t.deleteDataConfirm)).toBeDefined();
    expect(button(t.deleteEverything)).toBeUndefined();
    await press(t.deleteButton);
    expect(button(t.deleteEverything)).toBeDefined();
    expect(button(t.deleteDataConfirm)).toBeUndefined();
    await press(t.keepAccount);
    expect(button(t.deleteEverything)).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });

  it("deletes only the data through /api/user/data and then signs out to the start page", async () => {
    render(lang);
    await press(t.deleteDataButton);
    await press(t.deleteDataConfirm);
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/user/data"]);
    await vi.waitFor(() => expect(clerk.signOut).toHaveBeenCalledWith({ redirectUrl: pathTo(lang, "home") }));
  });

  it("deletes the shared sign-in through /api/user/delete", async () => {
    request.mockResolvedValue(new Response("{}", { status: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(lang);
    await press(t.deleteButton);
    await press(t.deleteEverything);
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/user/delete"]);
    expect(container.textContent).toContain(t.deleteFailed);
    expect(clerk.signOut).not.toHaveBeenCalled();
  });

  it("says what is left when the data is gone and the sign-in is not, and takes no further press", async () => {
    request.mockResolvedValue(new Response(JSON.stringify({ error: "sign_in_not_deleted" }), { status: 502 }));
    render(lang);
    await press(t.deleteButton);
    await press(t.deleteEverything);
    expect(container.textContent).toContain(t.deleteSignInLeft);
    expect(container.textContent).not.toContain(t.deleteFailed);
    expect(button(t.deleteButton)!.disabled).toBe(true);
    expect(button(t.exportButton)!.disabled).toBe(true);
    expect(button(dictionary[lang].termsGate.signOut)).toBeDefined();
  });
});
