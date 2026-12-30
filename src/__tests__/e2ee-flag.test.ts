// @vitest-environment node
// The switch on every entry point of the browser half: with E2EE_ENABLED off (the page is told `enabled: false`) nothing starts,
// nothing is opened and nothing is requested; with it on, the same calls work. Both states, at each way in.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { E2eeClient } from "@/lib/e2ee/client";
import { E2eeEngine } from "@/lib/e2ee/engine";
import { E2eeDisabledError, e2eeEnabledValue, requireE2ee } from "@/lib/e2ee/flag";
import { createHandler } from "@/lib/e2ee/handler";
import { MockE2eeService } from "@/lib/e2ee/mock-service";
import type { Reply, Request } from "@/lib/e2ee/rpc";
import { asUser, bytes, newBrowser, openTab, str } from "./e2ee-browser-fakes";

const LIB = path.resolve(__dirname, "../lib/e2ee");
/** The screens of the identity (recovery key, new device, safety numbers) are the package's own; the test below holds that no page mounts them. */
const SCREENS = path.resolve(__dirname, "../components/e2ee");

/** A Worker that is the real handler in this thread: the page's messages go in, the replies come back. */
function fakeWorker(handle: (request: Request) => Promise<Reply>) {
  const worker = {
    onmessage: null as ((event: { data: Reply }) => void) | null,
    postMessage(request: Request) {
      void handle(request).then((reply) => worker.onmessage?.({ data: reply }));
    },
    terminate: vi.fn(),
  };
  return worker as unknown as Worker & { terminate: ReturnType<typeof vi.fn> };
}

describe("the switch's value", () => {
  it("is on only for the text true, as on the server", () => {
    expect(e2eeEnabledValue("true")).toBe(true);
    for (const off of [undefined, "", "false", "1", "TRUE", "yes", " true"]) expect(e2eeEnabledValue(off)).toBe(false);
  });
  it("requireE2ee throws unless it is exactly true", () => {
    expect(() => requireE2ee(true)).not.toThrow();
    expect(() => requireE2ee(false)).toThrow(E2eeDisabledError);
    expect(() => requireE2ee("true" as unknown as boolean)).toThrow(E2eeDisabledError);
    expect(() => requireE2ee(undefined as unknown as boolean)).toThrow(E2eeDisabledError);
  });
});

describe("the engine", () => {
  it("is not made while the switch is off, and touches no database, lock or request", async () => {
    const touched = vi.fn();
    const spy = new Proxy({}, { get: () => touched });
    expect(() =>
      E2eeEngine.create({ enabled: false, profile: "p", Mls: touched as never, store: spy as never, vault: spy as never, locks: spy as never, api: spy as never }),
    ).toThrow(E2eeDisabledError);
    expect(touched).not.toHaveBeenCalled();
  });

  it("works while it is on", async () => {
    const service = new MockE2eeService();
    const tab = await openTab(newBrowser(), asUser(service, "alice"), { profile: "alice", enabled: true });
    expect((await tab.open()).deviceId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("the page's entry point", () => {
  it("refuses before it makes a worker when the switch is off", async () => {
    const createWorker = vi.fn();
    await expect(E2eeClient.open({ enabled: false, profile: "alice", createWorker })).rejects.toBeInstanceOf(E2eeDisabledError);
    expect(createWorker).not.toHaveBeenCalled();
  });

  it("opens, and carries a conversation through the worker's messages, when the switch is on", async () => {
    const service = new MockE2eeService();
    service.addMember("s1", "alice", "OWNER");
    service.addMember("s1", "bob");
    const make = (user: string) => {
      const browser = newBrowser();
      return fakeWorker(createHandler(async (options) => openTab(browser, asUser(service, user), { profile: options.profile, enabled: options.enabled })));
    };
    const a = await E2eeClient.open({ enabled: true, profile: "alice", createWorker: () => make("alice") });
    const b = await E2eeClient.open({ enabled: true, profile: "bob", createWorker: () => make("bob") });
    // a first device is set up the way a screen does it: the recovery key shown, then acknowledged
    for (const client of [a, b]) {
      expect(client.state).toBe("setup");
      expect((await client.beginSetup()).recoveryKey).toMatch(/^([0-9A-Z]{5}-){10}[0-9A-Z]{5}$/);
      await client.completeSetup(true);
      expect((await client.refresh()).state).toBe("ready");
    }
    const { groupId } = await a.createGroup("s1");
    await a.approvePerson(groupId, "bob", (await a.applicant(groupId, "bob"))!.key);
    expect((await a.addDevices(groupId, "bob")).added).toEqual([b.deviceId]);
    await b.joinWelcomes();
    await a.send(groupId, bytes("through the worker"));
    const got = await b.receive(groupId);
    expect(got.map((m) => str(m.plaintext))).toEqual(["through the worker"]);
    await expect(a.addDevices("no-such-group", "bob")).rejects.toThrow(/not in that group/);
    a.close();
    b.close();
  });
});

describe("the worker's handler", () => {
  it("answers a start with the switch off by refusing, and builds nothing", async () => {
    const start = vi.fn();
    const handle = createHandler(start);
    const reply = await handle({ id: 1, method: "start", args: [{ enabled: false, profile: "p" }] });
    expect(reply).toMatchObject({ id: 1, ok: false, error: { name: "E2eeDisabledError" } });
    expect(start).not.toHaveBeenCalled();
    expect(await handle({ id: 2, method: "open", args: [] })).toMatchObject({ ok: false, error: { message: expect.stringContaining("not been started") } });
  });

  it("refuses a method it does not know", async () => {
    const service = new MockE2eeService();
    const handle = createHandler(async (options) => openTab(newBrowser(), asUser(service, "alice"), { profile: options.profile }));
    expect((await handle({ id: 1, method: "start", args: [{ enabled: true, profile: "p" }] })).ok).toBe(true);
    const reply = await handle({ id: 2, method: "export_state" as never, args: [] });
    expect(reply).toMatchObject({ ok: false, error: { message: "Unknown method export_state" } });
  });
});

describe("the mock service of the routes' contract", () => {
  it("answers 404 to every route while it is off, after the person is known, and 401 to a visitor", async () => {
    const off = new MockE2eeService({ enabled: false });
    for (const [method, url] of [
      ["GET", "/api/e2ee/devices"],
      ["POST", "/api/e2ee/devices"],
      ["GET", "/api/e2ee/groups?deviceId=x"],
      ["GET", "/api/e2ee/welcomes?deviceId=x"],
    ]) {
      const response = await asUser(off, "alice")(url, { method, ...(method === "POST" ? { body: "{}" } : {}) });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Not found" });
    }
    expect((await off.fetch("/api/e2ee/devices")).status).toBe(401);
    expect((await new MockE2eeService().fetch("/api/e2ee/devices")).status).toBe(401);
  });
});

describe("every way in is behind the switch (the sources)", () => {
  const read = (file: string) => readFileSync(path.join(LIB, file), "utf8");

  it("makes an engine only through E2eeEngine.create, which checks the switch first", () => {
    const sources = readdirSync(LIB).filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"));
    for (const file of sources) {
      if (file === "engine.ts") continue;
      expect(read(file), file).not.toMatch(/new E2eeEngine\(/);
    }
    const engine = read("engine.ts");
    expect(engine).toMatch(/static create\(deps: EngineDeps\): E2eeEngine \{\s*requireE2ee\(deps\.enabled\);\s*return new E2eeEngine\(deps\);/);
    expect(engine).toMatch(/private constructor\(/);
  });

  it("makes a worker only after the switch is checked, and starts the engine only after it", () => {
    const client = read("client.ts");
    expect(client.indexOf("requireE2ee(options.enabled)")).toBeGreaterThan(-1);
    expect(client.indexOf("requireE2ee(options.enabled)")).toBeLessThan(client.indexOf("new Worker("));
    expect(client.match(/new Worker\(/g)).toHaveLength(1);
    const handler = read("handler.ts");
    expect(handler.indexOf("requireE2ee(options.enabled)")).toBeLessThan(handler.indexOf("await start(options)"));
  });

  it("opens the database and takes the locks only inside the worker's start", () => {
    for (const file of readdirSync(LIB).filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts") && f !== "worker.ts")) {
      // A definition ("function openDatabase(") is not a call.
      expect(read(file), file).not.toMatch(/(?<!function )\b(openDatabase|webLocks)\(/);
    }
    const worker = read("worker.ts");
    expect(worker).toMatch(/createHandler\(async \(options\) => \{[\s\S]*openDatabase\(\)[\s\S]*webLocks\(\)/);
  });
});

describe("nothing visible changes", () => {
  it("is imported by no page, component or route but the two encrypted workspaces, and that only for their types: the app's bundle does not carry it", () => {
    const src = path.resolve(__dirname, "..");
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === "__tests__" || full === LIB || full === SCREENS ? [] : walk(full);
        return /\.(ts|tsx|mjs|js)$/.test(entry.name) ? [full] : [];
      });
    const importers = walk(src).filter((file) => /from\s+["'](@\/lib\/e2ee|(\.\.?\/)+(lib\/)?e2ee)(\/[^"']*)?["']/.test(readFileSync(file, "utf8")));
    // The exceptions: the server checks a report's evidence with the same identity and protocol code the browsers sign with, and the
    // encrypted messages workspace names the package's types (a type import is erased: nothing of the package is loaded through it).
    // So do what renews a server's sealed names and what an open server page reads on an event, which are handed the open device
    // and load nothing themselves
    // and the parts that show who is in a server's group and let somebody in
    expect(importers.map((file) => path.relative(src, file)).sort()).toEqual([
      path.join("components", "chat", "EncryptedServerWorkspace.tsx"),
      path.join("components", "chat", "GroupPeople.tsx"),
      path.join("components", "direct", "EncryptedDirectWorkspace.tsx"),
      path.join("components", "server", "DeviceJoinApproval.tsx"),
      path.join("lib", "e2ee-server", "report-evidence.ts"),
      path.join("lib", "let-in.ts"),
      path.join("lib", "server-names.ts"),
      path.join("lib", "server-read.ts"),
    ]);
    for (const file of [path.join("components", "chat", "EncryptedServerWorkspace.tsx"), path.join("components", "chat", "GroupPeople.tsx"), path.join("components", "direct", "EncryptedDirectWorkspace.tsx"), path.join("components", "server", "DeviceJoinApproval.tsx"), path.join("lib", "let-in.ts"), path.join("lib", "server-names.ts"), path.join("lib", "server-read.ts")]) {
      const workspace = readFileSync(path.join(src, file), "utf8");
      const imports = [...workspace.matchAll(/^import\s+(type\s+)?[^;]*?from\s+["']@\/lib\/e2ee(\/[^"']*)?["'];?$/gm)];
      expect(imports.length, file).toBeGreaterThan(0);
      for (const line of imports) expect(line[1], line[0]).toBeTruthy();
    }
  });

  it("lets the report check take only the plain modules of the browser package: bytes, identity and the message protocol, never the engine or the wasm", () => {
    const source = readFileSync(path.resolve(__dirname, "../lib/e2ee-server/report-evidence.ts"), "utf8");
    const imported = [...source.matchAll(/from\s+["'](@\/lib\/e2ee\/[^"']+)["']/g)].map((m) => m[1]).sort();
    expect(imported).toEqual(["@/lib/e2ee/bytes", "@/lib/e2ee/dm-protocol", "@/lib/e2ee/identity"]);
  });

  it("has no page or route that mounts the identity screens or the device but the messages page, and that only behind the switch", () => {
    const src = path.resolve(__dirname, "..");
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === "__tests__" || full === SCREENS ? [] : walk(full);
        return /\.(ts|tsx|mjs|js)$/.test(entry.name) ? [full] : [];
      });
    const mounts = walk(src).filter((file) => /from\s+["'](@\/components\/e2ee|(\.\.?\/)+(components\/)?e2ee)(\/[^"']*)?["']/.test(readFileSync(file, "utf8")));
    expect(mounts.map((file) => path.relative(src, file)).sort()).toEqual([
      // The two frames mount the watch that makes an owed removal from any page; it opens a device only when told to
      path.join("chat-client", "frame.tsx"),
      path.join("chat-client", "screens.tsx"),
      path.join("components", "chat", "EncryptedServerWorkspace.tsx"),
      // One row of a person to let in, which opens nothing
      path.join("components", "chat", "GroupPeople.tsx"),
      // The names of the servers in a list: the read-only hook of the open device, and the one conditional provider of the server list
      path.join("components", "chat", "SealedNames.tsx"),
      path.join("components", "chat", "SealedNamesDevice.tsx"),
      path.join("components", "direct", "EncryptedDirectWorkspace.tsx"),
      // Opens the device of an owner or a moderator while somebody asks to join
      path.join("components", "server", "DeviceJoinApproval.tsx"),
      path.join("components", "settings", "DeviceEncryptionPanel.tsx"),
      path.join("components", "settings", "SealedSettingsName.tsx"),
      // The rename form reads the device SealedSettingsName opened, and opens none
      path.join("components", "settings", "ServerRenameForm.tsx"),
      path.join("site", "SiteFrame.tsx"),
      path.join("site", "pages", "MessagesPage.tsx"),
      path.join("site", "pages", "ServerChatPage.tsx"),
    ]);
    // The main origin's frame mounts the watch only with the switch on. The chat client is the encrypted app itself
    expect(readFileSync(path.join(src, "site", "SiteFrame.tsx"), "utf8")).toContain("{e2eeEnabled() && <RemovalWatch");
    // The page draws the provider and the encrypted workspace only inside the branch the server's switch opens
    const page = readFileSync(path.join(src, "site", "pages", "MessagesPage.tsx"), "utf8");
    const branch = page.indexOf("if (e2eeEnabled())");
    expect(branch).toBeGreaterThan(-1);
    expect(page.indexOf("<E2eeProvider")).toBeGreaterThan(branch);
    expect(page.indexOf("<EncryptedDirectWorkspace")).toBeGreaterThan(branch);
    expect(page.indexOf("<DirectWorkspace")).toBeGreaterThan(page.indexOf("<EncryptedDirectWorkspace"));
    // The channel page too: the provider and the encrypted workspace stand only in the branch of the server's switch, the plaintext one after it
    const channels = readFileSync(path.join(src, "site", "pages", "ServerChatPage.tsx"), "utf8");
    const on = channels.indexOf("const encrypted = e2eeEnabled()");
    expect(on).toBeGreaterThan(-1);
    expect(channels.indexOf("<E2eeProvider")).toBeGreaterThan(on);
    expect(channels.indexOf("<EncryptedServerWorkspace")).toBeGreaterThan(channels.indexOf("<E2eeProvider"));
    expect(channels.indexOf("<ServerWorkspace")).toBeGreaterThan(channels.indexOf("<EncryptedServerWorkspace"));
    expect(channels.match(/<E2eeProvider/g)).toHaveLength(1);
    // The chat client's screens have no such branch: it is served only where the switch is on, so what the endpoint says of it picks nothing,
    // and the plaintext workspaces are not in the file (chat-client-hostile-server.test.tsx lies to it)
    const client = readFileSync(path.join(src, "chat-client", "screens.tsx"), "utf8");
    expect(client.match(/<E2eeProvider/g)).toHaveLength(2);
    expect(client).toMatch(/<EncryptedServerWorkspace[^>]* saysOpen=\{data\.encrypted !== true\}/);
    expect(client).toMatch(/<EncryptedDirectWorkspace[^>]* saysOpen=\{data\.encrypted !== true\}/);
    expect(client.match(/data\.encrypted/g)).toHaveLength(2);
    expect(client).not.toMatch(/<ServerWorkspace|<DirectWorkspace|chat\/ServerWorkspace"|direct\/DirectWorkspace"/);
    // A server's settings: the owner's switch opens the device through the one panel that mounts it, and only where the chat client gave
    // the view a loader (`openDevice`), for a server that is not switched yet, inside the cut-over the server only sends while the switch is on.
    // The main origin's page gives none, and its settings never start the worker.
    const panel = readFileSync(path.join(src, "components", "settings", "DeviceEncryptionPanel.tsx"), "utf8");
    expect(panel.match(/<E2eeProvider/g)).toHaveLength(1);
    const view = readFileSync(path.join(src, "site", "pages", "ServerSettingsView.tsx"), "utf8");
    expect(view.match(/<DeviceEncryptionPanel/g)).toHaveLength(1);
    expect(view.indexOf("<DeviceEncryptionPanel")).toBeGreaterThan(view.indexOf("openDevice && !cutover.status.frozen"));
    expect(view.indexOf("openDevice && !cutover.status.frozen")).toBeGreaterThan(view.indexOf("{cutover && ("));
    // And the name of a switched server is opened by the same loader only: one more provider, in the one component that holds it
    expect(readFileSync(path.join(src, "components", "settings", "SealedSettingsName.tsx"), "utf8").match(/<E2eeProvider/g)).toHaveLength(1);
    expect(view.match(/<SealedSettingsName/g)).toHaveLength(1);
    expect(view.indexOf("<SealedSettingsName")).toBeGreaterThan(view.indexOf("openDevice && server.nameSealed"));
    expect(readFileSync(path.join(src, "components", "settings", "ServerRenameForm.tsx"), "utf8")).not.toMatch(/<E2eeProvider|E2eeClient/);
    // The server list: its one provider starts a device only for a list that holds a sealed server, and only where a loader was given
    const listDevice = readFileSync(path.join(src, "components", "chat", "SealedNamesDevice.tsx"), "utf8");
    expect(listDevice.match(/<E2eeProvider/g)).toHaveLength(1);
    expect(listDevice.indexOf("<E2eeProvider")).toBeGreaterThan(listDevice.indexOf("if (!needed || !openDevice)"));
    expect(client).toContain("needed={data.servers.some((s) => s.nameSealed)}");
    expect(readFileSync(path.join(src, "components", "chat", "SealedNames.tsx"), "utf8")).not.toMatch(/<E2eeProvider|E2eeClient\.open|import\("@\/lib\/e2ee/);
    expect(readFileSync(path.join(src, "site", "pages", "ServerSettingsPage.tsx"), "utf8")).not.toContain("openDevice");
    expect(client).toContain("<ServerSettingsView lang={useI18n().lang} data={data} openDevice={openDevice} />");
  });
});
