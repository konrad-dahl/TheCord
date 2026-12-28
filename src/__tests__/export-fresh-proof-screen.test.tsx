// The download button when the proof of the second factor is older than ten minutes: the export is refused, the page asks
// for the proof through the one prompt and then asks for the file again. The component and the prompt are the real ones.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ReverificationHost from "@/components/auth/ReverificationHost";
import GdprActions from "@/components/settings/GdprActions";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@clerk/nextjs", () => ({ useClerk: () => ({ signOut: vi.fn() }) }));

let container: HTMLDivElement;
let root: Root;
const request = vi.fn<typeof fetch>();
const downloaded = vi.fn();

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const stale = () => reply(403, { error: "reverification_required" });

beforeEach(() => {
  request.mockReset();
  downloaded.mockReset();
  vi.stubGlobal("fetch", request);
  // jsdom makes no object URLs and follows no download
  URL.createObjectURL = vi.fn(() => "blob:export");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloaded(this.download);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const buttonByText = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const press = (text: string) => act(async () => buttonByText(text)!.click());

async function pressDownload(lang: Lang) {
  act(() =>
    root.render(
      <I18nProvider lang={lang}>
        <ReverificationHost totp passkeys={0} />
        <GdprActions />
      </I18nProvider>,
    ),
  );
  await press(dictionary[lang].settings.exportButton);
}

async function enterCode(code: string) {
  const input = document.querySelector<HTMLInputElement>("dialog input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, code);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    document.querySelector("dialog form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe.each(["en", "sv"] as const)("downloading the data with a stale proof (%s)", (lang) => {
  const t = dictionary[lang];

  it("asks for the proof and then downloads the file", async () => {
    request.mockResolvedValueOnce(stale()).mockResolvedValueOnce(reply(200, { ok: true })).mockResolvedValueOnce(reply(200, { exportType: "GDPR Data Export" }));
    await pressDownload(lang);
    expect(document.querySelector("dialog h2")?.textContent).toBe(t.secondFactor.reverifyTitle);
    expect(downloaded).not.toHaveBeenCalled();

    await enterCode("123456");
    await vi.waitFor(() => expect(downloaded).toHaveBeenCalledTimes(1));
    expect(downloaded.mock.calls[0][0]).toMatch(/^thecord-data-export-.*\.json$/);
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/user/export", "/api/user/second-factor/verify", "/api/user/export"]);
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(buttonByText(t.settings.exportButton)?.disabled).toBe(false);
  });

  it("downloads nothing when the person cancels, says so and lets them try again", async () => {
    request.mockResolvedValueOnce(stale());
    await pressDownload(lang);
    await press(t.secondFactor.reverifyCancel);
    await vi.waitFor(() => expect(container.querySelector("[role=alert]")?.textContent).toBe(t.settings.exportFailed));
    expect(downloaded).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
    expect(buttonByText(t.settings.exportButton)?.disabled).toBe(false);
  });
});
