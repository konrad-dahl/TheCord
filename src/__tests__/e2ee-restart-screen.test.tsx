// The owner's restart in the server settings: a button for each open group, a dialog that says in the page's language what is
// lost before anything is sent, one request once the person confirms, and a refusal read out in the dialog.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RestartEncryption from "@/components/settings/RestartEncryption";
import { dictionary } from "@/i18n/dictionary";
import { I18nProvider } from "@/i18n/I18nProvider";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock.mockReset();
  router.refresh.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const groups = [
  { groupId: "g-server", channel: null },
  { groupId: "g-board", channel: { id: "c1", name: "board", nameSealed: null } },
];
const show = (lang: "en" | "sv", list = groups) =>
  act(() =>
    root.render(
      <I18nProvider lang={lang}>
        <RestartEncryption serverId="s1" groups={list} />
      </I18nProvider>,
    ),
  );
const click = async (el: Element | null | undefined) => {
  await act(async () => (el as HTMLElement).click());
};
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label);
const dialog = () => container.querySelector("dialog")!;
const reply = (status: number, body: unknown) => fetchMock.mockResolvedValue({ ok: status < 400, status, json: async () => body });

describe.each(["en", "sv"] as const)("restarting the encryption (%s)", (lang) => {
  const r = dictionary[lang].encryptionRestart;

  it("says what is lost and what stays, and sends nothing until it is confirmed", async () => {
    show(lang);
    await click(button(r.open));
    expect(dialog().open).toBe(true);
    for (const sentence of [r.dialogTitle, r.loseBroken, r.loseUnopened, r.loseWaiting, r.keepHistory, r.keepUnfetched, r.after]) {
      expect(dialog().textContent).toContain(sentence);
    }
    // The server's group is read to its end by the chat pages, so nothing fetched late is listed as lost
    expect(dialog().textContent).not.toContain(r.loseUnfetched);
    await click(button(r.cancel));
    expect(dialog().open).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("restarts the group that was picked, and points to the server", async () => {
    reply(200, { restarted: true });
    show(lang);
    await click([...container.querySelectorAll(".restart-groups button")][1]);
    expect(dialog().textContent).toContain(r.channelGroup("board"));
    expect(dialog().textContent).toContain(r.loseUnfetched);
    await click(button(r.confirm));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/servers/s1/e2ee/restart", expect.objectContaining({ method: "POST", body: JSON.stringify({ acknowledged: true, groupId: "g-board" }) }));
    expect(router.refresh).toHaveBeenCalled();
    expect(dialog().open).toBe(false);
    expect(container.querySelector(".restart-done")?.textContent).toContain(r.done);
  });

  it("keeps the dialog open with the reason when the server refuses", async () => {
    reply(409, { error: "no_open_group" });
    show(lang);
    await click(button(r.open));
    await click(button(r.confirm));
    expect(dialog().open).toBe(true);
    expect(dialog().querySelector('[role="alert"]')?.textContent).toMatch(lang === "en" ? /restarted already/ : /redan startats om/);
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("says so when there is no group to restart", () => {
    show(lang, []);
    expect(container.textContent).toContain(r.empty);
    expect(container.querySelector(".restart-groups")).toBeNull();
  });
});
