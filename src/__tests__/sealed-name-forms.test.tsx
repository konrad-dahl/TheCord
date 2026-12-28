// The three forms that name something on a server on end-to-end encryption: making a channel, renaming one and renaming the
// server. Each seals the name on the device and sends the sealed name only; where the device cannot, nothing is sent and the
// person is told. The device is stood in for here; the whole path on the real one is in e2ee-switched-server.test.ts.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChannelList from "@/components/chat/ChannelList";
import ServerRenameForm from "@/components/settings/ServerRenameForm";
import { DebugProvider } from "@/contexts/DebugContext";
import { I18nProvider } from "@/i18n/I18nProvider";
import type { RealtimeChannel } from "@/lib/realtime/bus";
import { renewServerNames } from "@/lib/server-names";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const phase = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/e2ee/E2eeProvider", () => ({ useE2ee: () => phase.current }));
vi.mock("@/lib/server-names", () => ({ renewServerNames: vi.fn(async () => undefined) }));

const channel = (id: string, name: string, position: number): RealtimeChannel => ({ id, name, nameSealed: `old-${id}`, position, isPrivate: false, serverId: "s1", createdAt: "2026-12-14T09:00:00.000Z" });
/** The list as the page draws it: the opened names over the sealed rows. */
const channels = [channel("c1", "general", 0), channel("c2", "critique", 1)];

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

const find = <T extends Element>(selector: string) => container.querySelector<T & Element>(selector)!;
const click = (el: Element) => act(async () => void (el as HTMLElement).click());
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const submit = (selector: string) => act(async () => void find(selector).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const byText = (text: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const sent = () => fetchMock.mock.calls.map(([url, init]) => [url, init.method, JSON.parse(init.body)]);
const alert = () => container.querySelector('[role="alert"]')?.textContent;

beforeEach(() => {
  phase.current = null;
  fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ channel: channel("c9", "c9", 2), name: "", nameSealed: "new-server" }) }));
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function list(sealName: (id: string, name: string) => Promise<string>) {
  await act(async () =>
    root.render(
      <I18nProvider lang="en">
        <DebugProvider>
          <ChannelList serverId="s1" channels={channels} activeId="c1" isOwner onChange={vi.fn()} sealName={sealName} />
        </DebugProvider>
      </I18nProvider>,
    ),
  );
}
const openAdd = () => click(find('button[aria-label="Add a channel"]'));
const openRename = async () => {
  await click(find('button[aria-label="Options for #critique"]'));
  await click(byText("Rename"));
};

describe("the channel list of an encrypted server", () => {
  it("makes a channel under an id of its own picking, with the name sealed for that id", async () => {
    const sealName = vi.fn(async (id: string, name: string) => `sealed:${id}:${name}`);
    await list(sealName);
    await openAdd();
    await type(find("#new-channel-name"), "weekend-plans");
    await submit("form.channel-form");
    const [url, method, body] = sent()[0];
    expect([url, method]).toEqual(["/api/servers/s1/channels", "POST"]);
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body).toEqual({ id: body.id, sealedName: `sealed:${body.id}:weekend-plans`, kind: "TEXT" });
  });

  it("renames a channel with a sealed name", async () => {
    await list(async (id, name) => `sealed:${id}:${name}`);
    await openRename();
    await type(find("input[data-channel-field]"), "reviews");
    await submit("form.channel-rename");
    expect(sent()).toEqual([["/api/servers/s1/channels/c2", "PATCH", { sealedName: "sealed:c2:reviews" }]]);
  });

  it("refuses a name another channel has, which the server cannot see", async () => {
    await list(async () => "sealed");
    await openRename();
    await type(find("input[data-channel-field]"), "general");
    await submit("form.channel-rename");
    expect(alert()).toBe("A channel with that name already exists");
    await openAdd();
    await type(find("#new-channel-name"), "critique");
    await submit("form.channel-form");
    expect(alert()).toBe("A channel with that name already exists");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing and says so when the device cannot seal", async () => {
    await list(async () => {
      throw new Error("This device cannot encrypt names for this server yet.");
    });
    await openAdd();
    await type(find("#new-channel-name"), "weekend-plans");
    await submit("form.channel-form");
    expect(alert()).toBe("This device cannot encrypt names for this server yet.");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the server's name in its settings, encrypted", () => {
  const seal = vi.fn(async (_server: string, _kind: string, _id: string, name: string) => `sealed:${name}`);
  const open = vi.fn(async () => ({ groupId: "g1", joined: true }));

  async function form() {
    await act(async () =>
      root.render(
        <I18nProvider lang="en">
          <ServerRenameForm serverId="s1" serverName="" sealed />
        </I18nProvider>,
      ),
    );
  }
  const input = () => find<HTMLInputElement>("#server-name");
  const status = () => find(".server-rename [role]").textContent;
  beforeEach(() => {
    phase.current = { kind: "open", client: { state: "ready", channels: { open }, names: { seal } } };
  });

  it("brings the names up to date and sends the new one sealed", async () => {
    await form();
    await type(input(), "  The hidden   club ");
    await submit("form.server-rename");
    expect(renewServerNames).toHaveBeenCalledWith(expect.objectContaining({ serverId: "s1", groupId: "g1" }));
    expect(seal).toHaveBeenCalledWith("s1", "server", "s1", "The hidden club");
    expect(sent()).toEqual([["/api/servers/s1", "PATCH", { sealedName: "sealed:The hidden club" }]]);
    expect(input().value).toBe("The hidden club");
    expect(status()).toBe("The server was renamed");
  });

  it("checks the name as the route checks a plain one, and sends nothing for a name too short", async () => {
    await form();
    await type(input(), "ab");
    await submit("form.server-rename");
    expect(alert()).toBe("Server name must be at least 3 characters");
    expect(fetchMock).not.toHaveBeenCalled();
    await type(input(), "");
    expect(byText("Rename server").disabled).toBe(true);
  });

  it.each([
    ["has no key", () => (phase.current = { kind: "open", client: { state: "ready", channels: { open }, names: { seal: async () => Promise.reject(new Error("no key")) } } })],
    ["is not in the group", () => (phase.current = { kind: "open", client: { state: "ready", channels: { open: async () => ({ groupId: "g1", joined: false }) }, names: { seal } } })],
    ["is not set up", () => (phase.current = { kind: "open", client: { state: "setup" } })],
    ["is not open", () => (phase.current = null)],
  ])("sends nothing and says so when the device %s", async (_why, arrange) => {
    arrange();
    await form();
    await type(input(), "The hidden club");
    await submit("form.server-rename");
    expect(alert()).toBe("This device cannot encrypt names for this server yet. Open the server here, wait until its name shows, and try again.");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(byText("Rename server").disabled).toBe(false);
  });
});
