// The owner's switch of a server on the page that runs the encryption (the chat origin): the person's device opens for the panel and the
// switch button is on only once it is ready, the names sent are sealed on that device for the server and every channel read at the
// click, the name key is in the server's group before the irreversible request is made, and a page that does not run the encryption
// (the main origin) keeps its button off. The device is a stand-in with the calls the panel makes; the real one is covered by
// e2ee-names-screens.test.tsx and the engine tests.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DeviceEncryptionPanel from "@/components/settings/DeviceEncryptionPanel";
import { translateError } from "@/i18n/dictionary";
import ServerSettingsView from "@/site/pages/ServerSettingsView";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import type { ServerSettingsOk } from "@/lib/chat-page-data/types";
import type { E2eeClient } from "@/lib/e2ee/client";
import type { DeviceState } from "@/lib/e2ee/engine";
import { pathTo } from "@/site/routes";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: () => undefined, replace: () => undefined }), usePathname: () => "/servers/s1/settings" }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
vi.mock("@/components/Icon", () => ({ default: () => null }));
vi.mock("@/components/LocalTime", () => ({ default: () => null }));
vi.mock("@/components/server/UnbanButton", () => ({ default: () => null }));
vi.mock("@/components/server/JoinApproval", () => ({ default: () => null }));
vi.mock("@/components/settings/ServerIdentityForm", () => ({ default: () => null }));
vi.mock("@/components/settings/ServerTransferForm", () => ({ default: () => null }));
vi.mock("@/components/settings/ServerRenameForm", () => ({ default: ({ sealed }: { sealed?: boolean }) => <form data-rename={sealed ? "sealed" : "plain"} /> }));

const STATUS = { enabledAt: null, frozen: false, purgedAt: null, backupsRollAt: null, backupsRolled: false };
const LEGACY = { messages: 4, files: 1, fileBytes: 2048, editTrails: 0, reactions: 1, reportCopies: 0 };
/** What the route lists for the owner at the click: the server and every channel it has, the private one the owner is not on included. */
const TO_SEAL = {
  server: { id: "s1", name: "Crew" },
  channels: [
    { id: "c1", name: "general" },
    { id: "c2", name: "plans" },
    { id: "c3", name: "board-only" },
  ],
};

/** A device with the calls the panel makes; every call is written to the shared `log` in the order it was made. */
function makeDevice(options: { state?: DeviceState; joined?: boolean; groupId?: string | null; publishFails?: boolean[]; openedName?: string } = {}) {
  const publishFails = [...(options.publishFails ?? [])];
  const client = {
    state: options.state ?? "ready",
    channels: {
      open: vi.fn(async () => {
        log.push("open");
        return { groupId: options.groupId === undefined ? "g1" : options.groupId, joined: options.joined ?? true, made: false, skipped: [] };
      }),
    },
    names: {
      createKey: vi.fn(async () => {
        log.push("createKey");
        return 1;
      }),
      publishKey: vi.fn(async () => {
        log.push("publishKey");
        if (publishFails.shift()) throw new Error("the group is not reachable");
        return { version: 1 };
      }),
      serverName: vi.fn(async () => options.openedName ?? null),
      switchNames: vi.fn(async (server: { id: string; name: string }, channels: { id: string; name: string }[]) => {
        log.push("switchNames");
        return { server: `sealed(${server.name})`, channels: Object.fromEntries(channels.map((c) => [c.id, `sealed(${c.name})`])) };
      }),
    },
    close: vi.fn(),
  };
  return { client: client as unknown as E2eeClient, raw: client };
}

type Reply = { status?: number; body: unknown };
let requests: { url: string; method: string; body: unknown }[];
let replies: { names: () => Reply; switch: () => Reply };
/** Every call the device and the page's own requests made, in one order. */
let log: string[];

let host: HTMLDivElement;
let root: Root;
const tr = (lang: Lang) => dictionary[lang];

async function settle() {
  for (let i = 0; i < 6; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}
const text = () => host.textContent ?? "";
const checkbox = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const button = () => host.querySelector<HTMLButtonElement>("button.btn-danger")!;
async function tick() {
  await act(async () => checkbox().click());
}
async function press() {
  await act(async () => button().click());
  await settle();
}

function panel(open: () => Promise<E2eeClient>, lang: Lang = "en") {
  act(() =>
    root.render(
      <I18nProvider lang={lang}>
        <DeviceEncryptionPanel serverId="s1" status={STATUS} legacy={LEGACY} backupWindowDays={7} profile="u-owen" openDevice={open} />
      </I18nProvider>,
    ),
  );
}

beforeEach(() => {
  refresh.mockReset();
  requests = [];
  log = [];
  replies = {
    names: () => ({ body: { status: STATUS, backupWindowDays: 7, legacy: LEGACY, names: TO_SEAL } }),
    switch: () => ({ body: { status: { ...STATUS, enabledAt: "2026-12-25T10:00:00.000Z", frozen: true } } }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      log.push(`${method} ${url}`);
      const answer = method === "POST" ? replies.switch() : replies.names();
      const status = answer.status ?? 200;
      return { ok: status >= 200 && status < 300, status, json: async () => answer.body, clone() { return this; } };
    }),
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the owner's switch on the page that runs the encryption", () => {
  it("keeps the button off while the device opens and says so", async () => {
    panel(() => new Promise<E2eeClient>(() => undefined));
    await settle();
    await tick();
    expect(button().disabled).toBe(true);
    expect(text()).toContain(tr("en").sealedChannels.starting);
    expect(text()).not.toContain(tr("en").encryption.needsEncryptedApp);
  });

  it("shows an error in the existing style, with the button off, when the device cannot be opened", async () => {
    panel(() => Promise.reject(new Error("no worker")));
    await settle();
    await tick();
    expect(button().disabled).toBe(true);
    const alert = host.querySelector('[role="alert"].inline-error');
    expect(alert?.textContent).toBe(tr("en").sealedChannels.failed);
  });

  it.each(["setup", "enrol", "pending", "removed"] as const)("keeps the button off for a device whose identity is not ready (%s) and points to the server, where it is set up", async (state) => {
    const device = makeDevice({ state });
    panel(async () => device.client);
    await settle();
    await tick();
    expect(button().disabled).toBe(true);
    expect(text()).toContain(tr("en").encryption.needsIdentity);
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/en/servers/s1");
    expect(requests).toEqual([]);
  });

  it("turns the button on for a ready device once the box is ticked, and off without the tick", async () => {
    const device = makeDevice();
    panel(async () => device.client);
    await settle();
    expect(button().disabled).toBe(true);
    await tick();
    expect(button().disabled).toBe(false);
    await tick();
    expect(button().disabled).toBe(true);
    // Nothing is read, made or sent before the click
    expect(requests).toEqual([]);
    expect(log).toEqual([]);
    expect(text()).not.toContain(tr("en").encryption.needsEncryptedApp);
  });

  it("sends a sealed name for the server and for every channel, read at the click, with the key already in the group", async () => {
    const device = makeDevice();
    panel(async () => device.client);
    await settle();
    await tick();
    await press();
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual(["GET /api/servers/s1/e2ee", "POST /api/servers/s1/e2ee/switch"]);
    expect(requests[1].body).toEqual({
      acknowledged: true,
      names: { server: "sealed(Crew)", channels: { c1: "sealed(general)", c2: "sealed(plans)", c3: "sealed(board-only)" } },
    });
    // The group is opened, the key made and sent into it, then the names are read and sealed, and only then does the switch go out; the key is sent again after it
    expect(device.raw.channels.open).toHaveBeenCalledWith("s1");
    expect(device.raw.names.publishKey).toHaveBeenNthCalledWith(1, "g1", "s1");
    expect(log).toEqual(["open", "createKey", "publishKey", "GET /api/servers/s1/e2ee", "switchNames", "POST /api/servers/s1/e2ee/switch", "publishKey"]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("reads the channel list at the moment of the click: a channel added after the page was drawn is sealed too", async () => {
    const device = makeDevice();
    panel(async () => device.client);
    await settle();
    await tick();
    replies.names = () => ({ body: { names: { ...TO_SEAL, channels: [...TO_SEAL.channels, { id: "c4", name: "added-just-now" }] } } });
    await press();
    expect((requests[1].body as { names: { channels: Record<string, string> } }).names.channels).toHaveProperty("c4", "sealed(added-just-now)");
  });

  it("sends nothing to the switch route when the key cannot be put into the group first", async () => {
    const device = makeDevice({ publishFails: [true] });
    panel(async () => device.client);
    await settle();
    await tick();
    await press();
    expect(requests.filter((r) => r.method === "POST")).toEqual([]);
    expect(device.raw.names.switchNames).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(tr("en").encryption.switchFailed);
    expect(button().disabled).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    ["has no group", { groupId: null }, "failed"],
    ["is not in the group yet", { joined: false }, "joining"],
  ] as const)("sends nothing when this device %s, and says why", async (_why, options, key) => {
    const device = makeDevice(options);
    panel(async () => device.client);
    await settle();
    await tick();
    await press();
    expect(requests).toEqual([]);
    expect(device.raw.names.publishKey).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(tr("en").sealedChannels[key]);
  });

  it("says that nothing was switched when a channel was added or removed under it (409 names_mismatch), in both languages", async () => {
    for (const lang of ["en", "sv"] as const) {
      const device = makeDevice();
      act(() => root.unmount());
      root = createRoot(host);
      replies.switch = () => ({ status: 409, body: { error: "names_mismatch" } });
      panel(async () => device.client, lang);
      await settle();
      await tick();
      await press();
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(tr(lang).encryption.namesChanged);
    }
    expect(refresh).not.toHaveBeenCalled();
  });

  it("goes on to the refreshed page when the second sending of the key fails: the switch is made and the first sending stands", async () => {
    const device = makeDevice({ publishFails: [false, true] });
    panel(async () => device.client);
    await settle();
    await tick();
    await press();
    expect(device.raw.names.publishKey).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("closes the device when the panel goes", async () => {
    const device = makeDevice();
    panel(async () => device.client);
    await settle();
    act(() => root.unmount());
    expect(device.raw.close).toHaveBeenCalledTimes(1);
    root = createRoot(host);
  });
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
  cutover: { status: STATUS, legacy: LEGACY, backupWindowDays: 7 },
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

describe("which settings pages open the device", () => {
  it("opens it for the owner of a server not yet switched, with the person's own profile", async () => {
    const device = makeDevice();
    const open = vi.fn(async () => device.client);
    view(settings(), open);
    await settle();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("u-owen");
  });

  it("does not open it for a moderator, who has no switch", async () => {
    const open = vi.fn(async () => makeDevice().client);
    view(settings({ role: "MODERATOR", cutover: null }), open);
    await settle();
    expect(open).not.toHaveBeenCalled();
    expect(host.querySelector(".server-encryption")).toBeNull();
  });

  it("does not open it for a server that is already switched, and still offers the purge", async () => {
    const open = vi.fn(async () => makeDevice().client);
    const frozen = { ...STATUS, enabledAt: "2026-12-25T10:00:00.000Z", frozen: true };
    view(settings({ cutover: { status: frozen, legacy: LEGACY, backupWindowDays: 7 } }), open);
    await settle();
    expect(open).not.toHaveBeenCalled();
    expect(button().textContent).toBe(tr("en").encryption.purgeButton);
    await tick();
    expect(button().disabled).toBe(false);
  });

  it("does not open it while the encryption is off (no cut-over in the answer)", async () => {
    const open = vi.fn(async () => makeDevice().client);
    view(settings({ cutover: null }), open);
    await settle();
    expect(open).not.toHaveBeenCalled();
  });

  it.each(["sv", "en"] as const)("keeps the main origin's page as it was in %s: no device, the button off and the sentence about the encrypted app", async (lang) => {
    view(settings(), undefined, lang);
    await settle();
    await tick();
    expect(button().disabled).toBe(true);
    expect(text()).toContain(tr(lang).encryption.needsEncryptedApp);
    expect(text()).not.toContain(tr(lang).sealedChannels.starting);
    expect(requests).toEqual([]);
  });
});

describe("the settings of a server with no history", () => {
  const NONE = { messages: 0, files: 0, fileBytes: 0, editTrails: 0, reactions: 0, reportCopies: 0 };
  const switched = { ...STATUS, enabledAt: "2026-12-25T10:00:00.000Z", frozen: true };
  const empty = (status = STATUS) => settings({ cutover: { status, legacy: NONE, backupWindowDays: 7 } });
  const section = () => host.querySelector(".server-encryption")!;

  it.each(["en", "sv"] as const)("offers no switch before the names are sealed, in %s: it says they are sealed when the server is opened", async (lang) => {
    for (const chat of [true, false]) {
      act(() => root.unmount());
      root = createRoot(host);
      const open = vi.fn(async () => makeDevice().client);
      view(empty(), chat ? open : undefined, lang);
      await settle();
      expect(section().querySelector("button, input")).toBeNull();
      expect(section().textContent).toContain(tr(lang).encryption.namesPending);
      expect(section().querySelector("a")?.getAttribute("href")).toBe(pathTo(lang, "server", { id: "s1" }));
      expect(open).not.toHaveBeenCalled();
    }
  });

  it("offers neither the switch nor a deletion once they are sealed", async () => {
    view(empty(switched), async () => makeDevice().client);
    await settle();
    expect(section().querySelector("button, input")).toBeNull();
    expect(section().textContent).toContain(tr("en").encryption.namesSealed);
    expect(section().textContent).not.toContain(tr("en").encryption.frozenTitle);
  });

  it.each([
    ["a readable file", { files: 1 }],
    ["a copy of a reported text", { reportCopies: 1 }],
  ])("keeps the switch for a server that holds %s and no message", async (_what, held) => {
    view(settings({ cutover: { status: STATUS, legacy: { ...NONE, ...held }, backupWindowDays: 7 } }), async () => makeDevice().client);
    await settle();
    expect(button().textContent).toBe(tr("en").encryption.switchButton);
  });
});

describe("the settings of a server that is already switched", () => {
  const ID = "5e5e5e5e-5555-4555-8555-555555555555";
  const frozen = { ...STATUS, enabledAt: "2026-12-25T10:00:00.000Z", frozen: true };
  const sealedData = (over: Partial<ServerSettingsOk> = {}) =>
    settings({ serverId: ID, server: { name: "", nameSealed: "c2VhbGVk", iconId: null, description: null, requireApproval: false }, cutover: { status: frozen, legacy: LEGACY, backupWindowDays: 7 }, ...over });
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
    const device = makeDevice({ openedName: "Crew" });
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
  it.each(["legacy_frozen", "already_switched", "not_switched", "already_purged", "names_mismatch"])("%s reads as a sentence in English and in Swedish", (code) => {
    for (const lang of ["en", "sv"] as const) {
      const sentence = translateError(lang, code);
      expect(sentence).not.toBe(code);
      expect(sentence).toMatch(/\s/);
    }
  });
});
