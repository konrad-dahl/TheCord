// What the tests of the browser half of the end-to-end encryption share: the wasm module loaded from its file, Web Locks
// (a fair queue with shared and exclusive holders), and a device (an engine with its own store) that can be "reloaded".
import { readFileSync } from "node:fs";
import path from "node:path";
import { E2eeApi, type Fetch } from "@/lib/e2ee/api";
import { E2eeEngine, type MlsClass } from "@/lib/e2ee/engine";
import type { LockMode, LockProvider } from "@/lib/e2ee/locks";
import { MemoryStateStore, type StateStore } from "@/lib/e2ee/store";
import { MemoryKeyStore, Vault } from "@/lib/e2ee/vault";
import { loadMls } from "@/lib/e2ee/wasm";

export const WASM_DIR = path.resolve(__dirname, "../lib/e2ee/wasm");

export function wasmBytes(file = "pkg/mls_bg.wasm"): Uint8Array {
  return new Uint8Array(readFileSync(path.join(WASM_DIR, file)));
}

export function loadModule(): Promise<MlsClass> {
  return loadMls(wasmBytes());
}

/** The Web Locks API in memory: requests for one name are granted in order; shared ones together, exclusive ones alone. */
export class MemoryLocks implements LockProvider {
  private queues = new Map<string, { mode: LockMode; run: () => void }[]>();
  private holders = new Map<string, { exclusive: boolean; count: number }>();
  /** The most holders of one name at once, and the most exclusive ones at once (must stay 1). */
  maxExclusive = 0;

  request<T>(name: string, mode: LockMode, fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const queue = this.queues.get(name) ?? [];
      this.queues.set(name, queue);
      queue.push({
        mode,
        run: () => {
          const held = this.holders.get(name) ?? { exclusive: false, count: 0 };
          held.count += 1;
          held.exclusive = mode === "exclusive";
          this.holders.set(name, held);
          if (mode === "exclusive") this.maxExclusive = Math.max(this.maxExclusive, held.count);
          fn().then(resolve, reject).finally(() => {
            held.count -= 1;
            this.pump(name);
          });
        },
      });
      this.pump(name);
    });
  }

  private pump(name: string) {
    const queue = this.queues.get(name) ?? [];
    for (;;) {
      const next = queue[0];
      const held = this.holders.get(name);
      const count = held?.count ?? 0;
      if (!next) return;
      if (count > 0 && (next.mode === "exclusive" || held?.exclusive)) return;
      queue.shift();
      next.run();
    }
  }
}

export interface Browser {
  store: StateStore;
  keys: MemoryKeyStore;
  locks: MemoryLocks;
}

/** What one browser profile holds that outlives a page: its database and its locks. */
export function newBrowser(): Browser {
  return { store: new MemoryStateStore(), keys: new MemoryKeyStore(), locks: new MemoryLocks() };
}

/** A tab: a new engine (and so a new wasm instance, nothing in memory) on a browser's database. */
export async function openTab(browser: Browser, fetchFn: Fetch, options: { profile?: string; enabled?: boolean; uuid?: () => string; now?: () => number; removing?: () => void } = {}) {
  const Mls = await loadModule();
  return E2eeEngine.create({
    enabled: options.enabled ?? true,
    profile: options.profile ?? "profile",
    Mls,
    store: browser.store,
    vault: new Vault(browser.keys),
    locks: browser.locks,
    api: new E2eeApi(fetchFn),
    ...(options.uuid ? { randomUUID: options.uuid } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.removing ? { removing: options.removing } : {}),
  });
}

export const asUser = (service: { fetch: (i: string, init?: RequestInit) => Promise<Response> }, user: string): Fetch => (input, init) =>
  service.fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), "x-mock-user": user } });

export const bytes = (text: string) => new TextEncoder().encode(text);
export const str = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null);

/**
 * Opens a device and, when it is the person's first, sets the identity up the way a screen does (the recovery key shown, then
 * acknowledged). Answers the device id, and the recovery key when this call made one.
 */
export async function provision(engine: E2eeEngine): Promise<{ deviceId: string; recoveryKey: string | null }> {
  const first = await engine.open();
  if (first.state === "ready") return { deviceId: first.deviceId, recoveryKey: null };
  if (first.state !== "setup") throw new Error(`The device is in state ${first.state}, not a first one`);
  const { recoveryKey } = await engine.beginSetup();
  await engine.completeSetup({ acknowledged: true });
  return { deviceId: first.deviceId, recoveryKey };
}

/**
 * The press of an owner or a moderator, for tests about something else: `engine`'s person approves these people for the group, each
 * for the identity key their log names. Somebody with no identity yet is passed over, as the screen has nothing to approve.
 */
export async function approve(engine: E2eeEngine, groupId: string, ...userIds: string[]): Promise<void> {
  for (const userId of userIds) {
    const found = await engine.applicant(groupId, userId);
    if (found) await engine.approvePerson(groupId, userId, found.key);
  }
}

/** Approves people and adds the devices they have: what a press does. */
export async function letIn(engine: E2eeEngine, groupId: string, ...userIds: string[]) {
  await approve(engine, groupId, ...userIds);
  const added: string[] = [];
  for (const userId of userIds) added.push(...(await engine.addDevices(groupId, userId)).added);
  return { added };
}

/**
 * What a press ends with: `engine`'s device says in the group which server it is of and who is in, and the others read it. Before that a
 * device that was welcomed has only the server's word for it, and adds nobody.
 */
export async function saysWhose(engine: E2eeEngine, serverId: string, groupId: string, ...readers: E2eeEngine[]): Promise<void> {
  await engine.people.tell(serverId, groupId);
  for (const reader of readers) {
    const read = await reader.receive(groupId);
    if (!(await reader.boundTo(groupId))) throw new Error("The word on whose group it is was not heard");
    await reader.ack(groupId, Math.max(0, ...read.map((m) => m.seq)));
  }
}

/** Opens a server whose members the person at this device has approved, every one. */
export async function openApproved(engine: E2eeEngine, serverId: string, members: string[]) {
  const first = await engine.channels.open(serverId);
  if (!first.joined) return first;
  const { userId: me } = await engine.whoami();
  await approve(engine, first.groupId!, ...members.filter((id) => id !== me));
  return { ...(await engine.channels.open(serverId, { members })), made: first.made };
}
