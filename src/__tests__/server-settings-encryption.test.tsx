// What a server's settings say of its encryption, and how they name a server whose name is sealed: where the server stands in its switch
// (there is nothing to press: the owner's device makes it when the server is opened), the name opened on the person's device where the
// page runs the encryption (the chat origin), and a placeholder where it does not (the main origin). The device is a stand-in with the
// calls the page makes; the real one is covered by e2ee-names-screens.test.tsx and the engine tests.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ServerSettingsView from "@/site/pages/ServerSettingsView";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, translateError, type Lang } from "@/i18n/dictionary";
import type { ServerSettingsOk } from "@/lib/chat-page-data/types";
import type { E2eeClient } from "@/lib/e2ee/client";
import { LEGACY_BACKUP_WINDOW_DAYS, NO_HISTORY, type CutoverStatus } from "@/lib/legacy-cutover";
import { pathTo } from "@/site/routes";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: () => undefined, replace: () => undefined }), usePathname: () => "/servers/s1/settings" }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
vi.mock("@/components/Icon", () => ({ default: () => null }));
vi.mock("@/components/LocalTime", () => ({ default: () => null }));
vi.mock("@/components/server/UnbanButton", () => ({ default: () => null }));
vi.mock("@/components/server/JoinApproval", () => ({ default: () => null }));
vi.mock("@/components/server/DeviceJoinApproval", () => ({ default: () => null }));
vi.mock("@/components/settings/ServerIdentityForm", () => ({ default: () => null }));
vi.mock("@/components/settings/ServerTransferForm", () => ({ default: () => null }));
vi.mock("@/components/settings/ServerRenameForm", () => ({ default: ({ sealed }: { sealed?: boolean }) => <form data-rename={sealed ? "sealed" : "plain"} /> }));

const STATUS: CutoverStatus = { enabledAt: null, frozen: false, purgedAt: null, backupsRollAt: null, backupsRolled: false };
const SWITCHED: CutoverStatus = { ...STATUS, enabledAt: "2026-12-25T10:00:00.000Z", frozen: true };
const at = (status: CutoverStatus) => ({ status, legacy: NO_HISTORY, backupWindowDays: LEGACY_BACKUP_WINDOW_DAYS });

/** A ready device that opens the server's name as `openedName`, or holds no key for it. */
function makeDevice(openedName: string | null = null) {
  const raw = { state: "ready", names: { serverName: vi.fn(async () => openedName) }, close: vi.fn() };
  return { client: raw as unknown as E2eeClient, raw };
}

let host: HTMLDivElement;
let root: Root;
const tr = (lang: Lang) => dictionary[lang];
const text = () => host.textContent ?? "";
async function settle() {
  for (let i = 0; i < 6; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("nothing is asked here"))));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settings = (over: Partial<ServerSettingsOk> = {}): ServerSettingsOk => ({
  kind: "ok",
  serverId: "s1",
  viewerId: "u-owen",
  server: { name: "Crew", nameSealed: null, iconId: null, description: null, requireApproval: false },
  role: "OWNER",
  transferCandidates: [],
  pending: [],
  audit: { entries: [], nextBefore: null },
  before: null,
  bans: [],
  cutover: at(STATUS),
  ...over,
});

function view(data: ServerSettingsOk, openDevice?: (profile: string) => Promise<E2eeClient>, lang: Lang = "en") {
  act(() =>
    root.render(
      <I18nProvider lang={lang}>
        <ServerSettingsView lang={lang} data={data} openDevice={openDevice} />
      </I18nProvider>,
    ),
  );
}

describe("where a server stands in its switch", () => {
  const section = () => host.querySelector(".server-encryption");

  it.each(["en", "sv"] as const)("says before it that the names are sealed when the server is opened, links there and offers nothing to press, in %s", async (lang) => {
    for (const chat of [true, false]) {
      act(() => root.unmount());
      root = createRoot(host);
      const open = vi.fn(async () => makeDevice().client);
      view(settings(), chat ? open : undefined, lang);
      await settle();
      expect(section()!.querySelector("button, input")).toBeNull();
      expect(section()!.textContent).toContain(tr(lang).encryption.namesPending);
      expect(section()!.querySelector("a")?.getAttribute("href")).toBe(pathTo(lang, "server", { id: "s1" }));
      expect(open).not.toHaveBeenCalled();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("says after it that the names are sealed, and offers neither a switch nor a deletion", async () => {
    view(settings({ cutover: at(SWITCHED) }));
    await settle();
    expect(section()!.querySelector("button, input, a")).toBeNull();
    expect(section()!.textContent).toContain(tr("en").encryption.namesSealed);
  });

  it("says for a server whose readable messages were deleted when that was, and until when the backups hold them", async () => {
    const purged = { ...SWITCHED, purgedAt: "2026-12-26T10:00:00.000Z", backupsRollAt: "2027-01-02T10:00:00.000Z" };
    view(settings({ cutover: at(purged) }));
    await settle();
    expect(section()!.textContent).toContain(tr("en").encryption.purgedOn("26 Dec 2026"));
    expect(section()!.textContent).toContain(tr("en").encryption.backupsHold("2 Jan 2027"));
    view(settings({ cutover: at({ ...purged, backupsRolled: true }) }));
    await settle();
    expect(section()!.textContent).toContain(tr("en").encryption.backupsRolled);
  });

  it("is not shown to a moderator, nor while the encryption is off (no cut-over in the answer)", async () => {
    view(settings({ role: "MODERATOR", cutover: null }));
    await settle();
    expect(section()).toBeNull();
    view(settings({ cutover: null }));
    await settle();
    expect(section()).toBeNull();
  });
});

describe("the settings of a server that is already switched", () => {
  const ID = "5e5e5e5e-5555-4555-8555-555555555555";
  const sealedData = (over: Partial<ServerSettingsOk> = {}) =>
    settings({ serverId: ID, server: { name: "", nameSealed: "c2VhbGVk", iconId: null, description: null, requireApproval: false }, cutover: at(SWITCHED), ...over });
  const deleteLabel = () => host.querySelector("label[for=server-delete-confirm]")?.textContent;

  it.each(["en", "sv"] as const)("shows the placeholder, no rename form and a word to type where no device opens the name (the main origin, %s)", async (lang) => {
    view(sealedData(), undefined, lang);
    await settle();
    expect(host.querySelector(".eyebrow")?.textContent).toBe(tr(lang).sealedChannels.serverNameLocked);
    expect(text()).toContain(tr(lang).serverSettings.renameSealed);
    expect(text()).not.toContain(tr(lang).serverSettings.nameLead);
    expect(host.querySelector("[data-rename]")).toBeNull();
    expect(deleteLabel()).toBe(tr(lang).serverSettings.deleteConfirmLabel(tr(lang).serverSettings.deleteWord));
    expect(text()).not.toContain(ID);
  });

  it("opens the name on the chat client, shows it in the eyebrow and asks for it to confirm a deletion", async () => {
    const device = makeDevice("Crew");
    const open = vi.fn(async () => device.client);
    view(sealedData(), open);
    await settle();
    expect(open).toHaveBeenCalledWith("u-owen");
    expect(device.raw.names.serverName).toHaveBeenCalledWith(ID, "c2VhbGVk");
    expect(host.querySelector(".eyebrow")?.textContent).toBe("Crew");
    expect(deleteLabel()).toBe(tr("en").serverSettings.deleteConfirmLabel("Crew"));
    // The owner renames it here, with a name sealed on this device
    expect(host.querySelector("[data-rename]")?.getAttribute("data-rename")).toBe("sealed");
    expect(text()).not.toContain(tr("en").serverSettings.renameSealed);
    const input = host.querySelector<HTMLInputElement>("#server-delete-confirm")!;
    const deleteButton = () => host.querySelector<HTMLButtonElement>(".server-danger button")!;
    expect(deleteButton().disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Crew");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(deleteButton().disabled).toBe(false);
    expect(text()).not.toContain(ID);
  });

  it("keeps the placeholder and the word on the chat client while the device holds no key for the name", async () => {
    view(sealedData(), async () => makeDevice().client);
    await settle();
    expect(host.querySelector(".eyebrow")?.textContent).toBe(tr("en").sealedChannels.serverNameLocked);
    expect(deleteLabel()).toBe(tr("en").serverSettings.deleteConfirmLabel("delete"));
  });
});

describe("the answers of the cut-over, in words", () => {
  it.each(["already_switched", "not_switched", "names_mismatch"])("%s reads as a sentence in English and in Swedish", (code) => {
    for (const lang of ["en", "sv"] as const) {
      const sentence = translateError(lang, code);
      expect(sentence).not.toBe(code);
      expect(sentence).toMatch(/\s/);
    }
  });
});
