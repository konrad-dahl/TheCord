// @vitest-environment node
// What one message costs a server's open pages, with many devices in one group, on the real OpenMLS module and the real
// /api/e2ee routes (the in-memory database of the route tests, only the session faked). Each page hears the live stream's event
// and does what EncryptedServerWorkspace does with it (readServerGroup, then the open channel and what is unread), and every
// request it makes is counted. A device that is up to date needs none, however many devices are in the group.
//
// The scale run (`pnpm run test:scale`) takes 100 devices: 10 members with 10 each, the most a person may have. It takes
// minutes, so every other run holds the same count with 20 devices.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createFakeE2eeDb } from "./fake-e2ee-db";
import { people, session, type Who } from "./e2ee-helpers";
import { newBrowser, openTab, provision } from "./e2ee-browser-fakes";
import { resetLimits } from "@/lib/limits";
import { subscribeUser, type DirectEvent } from "@/lib/realtime/direct";
import { readServerGroup } from "@/lib/server-read";
import { renewServerNames } from "@/lib/server-names";
import type { E2eeEngine } from "@/lib/e2ee/engine";

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("./fake-e2ee-db").createFakeE2eeDb> }));

vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_target, key) => (db.current.prisma as never)[key] }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/second-factor/gate", () => ({ requireFreshProof: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => (session.person ? { user: session.person, refusal: null } : { user: null, refusal: null })),
}));

import { routeFetch } from "./e2ee-route-fetch";

const MEMBERS = process.env.E2EE_SCALE ? 10 : 2;
const DEVICES_EACH = 10;
const MESSAGES = 3;
const SERVER = "5ca1e100-0000-4000-8000-000000000001";
const CHANNEL = "5ca1e100-0000-4000-8000-000000000002";

type Event = Extract<DirectEvent, { type: "e2ee.message" }>;

interface Page {
  userId: string;
  engine: E2eeEngine;
  groupId: string;
  requests: string[];
  heard: Event[];
}

const pages: Page[] = [];

/** What the page does for one event of its stream: the read, then the open channel and what is unread. */
async function answer(page: Page, event: Event) {
  const { engine, groupId } = page;
  if (event.groupId !== groupId) return void (await engine.dm.deliverMarkers(event));
  await readServerGroup({
    device: engine,
    serverId: SERVER,
    delivered: event,
    takeNames: async (held) => void (await engine.names.receiveKeys(groupId, SERVER, { held })),
    privateChannels: () => [],
    closedChannels: async () => [],
    renewNames: async (held) => {
      if (page === pages[0]) await renewServerNames({ serverId: SERVER, groupId, names: engine.names, held });
    },
    checkBuilds: async () => void (await engine.builds.warnings(SERVER, null)),
  });
  await engine.channels.messages(SERVER, CHANNEL, { limit: 101 });
  await engine.channels.unread(SERVER, { readable: [CHANNEL], held: true });
}

/** Sends one message and lets every open page answer what its stream said. Answers each page's requests for it. */
async function deliver(from: Page, text: string): Promise<string[][]> {
  for (const page of pages) page.heard.length = 0;
  await from.engine.channels.send(SERVER, CHANNEL, { text });
  for (const page of pages) page.requests.length = 0;
  for (const page of pages) for (const event of page.heard) await answer(page, event);
  return pages.map((page) => [...page.requests]);
}

beforeAll(async () => {
  db.current = createFakeE2eeDb();
  vi.stubEnv("E2EE_ENABLED", "true");
  for (let i = 0; i < MEMBERS; i++) {
    const userId = `u-${String(i).padStart(3, "0")}`;
    (people as Record<string, { id: string; name: string; email: string }>)[userId] = { id: userId, name: userId, email: `${userId}@example.test` };
    db.current.tables.member.rows.push({ id: `m-${userId}`, userId, serverId: SERVER, role: i === 0 ? "OWNER" : "GUEST" });
    let first: E2eeEngine | null = null;
    for (let d = 0; d < DEVICES_EACH; d++) {
      const requests: string[] = [];
      const route = routeFetch(userId as Who);
      const engine = await openTab(
        newBrowser(),
        (input, init) => {
          resetLimits();
          requests.push(`${init?.method ?? "GET"} ${input.replace(/^\/api\/e2ee/, "").replace(/[0-9a-f-]{36}|u-\d{3}/g, ":id").replace(/\d+/g, "n")}`);
          return route(input, init);
        },
        { profile: `${userId}-${d}` },
      );
      if (!first) {
        await provision(engine);
        first = engine;
      } else {
        // A further device of the same person is certified by the first
        await engine.open();
        const { code } = await engine.requestEnrolment();
        await first.approveEnrolment(code);
        await engine.completeEnrolment();
      }
      const page: Page = { userId, engine, groupId: "", requests, heard: [] };
      pages.push(page);
    }
    subscribeUser(userId, (event) => {
      if (event.type === "e2ee.message") for (const page of pages) if (page.userId === userId) page.heard.push(event);
    });
  }
  const owner = pages[0];
  owner.groupId = (await owner.engine.channels.open(SERVER, { members: [...new Set(pages.map((p) => p.userId))] })).groupId!;
  for (const page of pages.slice(1)) page.groupId = (await page.engine.channels.open(SERVER)).groupId!;
  await owner.engine.names.createKey(SERVER);
  await owner.engine.names.publishKey(owner.groupId, SERVER);
  // Every page is opened, as on a fresh load: a person's devices join their own group (where read markers travel), and each reads.
  // The first load of a person's first device makes that group and the next one adds the other devices to it
  for (let i = 0; i < pages.length; i += DEVICES_EACH) for (let load = 0; load < 2; load++) await pages[i].engine.dm.syncDevices();
  for (const page of pages) {
    await page.engine.names.receiveKeys(page.groupId, SERVER);
    await page.engine.channels.receive(SERVER);
    await page.engine.dm.receiveMarkers();
  }
}, 900_000);

describe(`a group of ${MEMBERS * DEVICES_EACH} devices with every page open`, () => {
  it("costs an up-to-date page no request for a message, and the same few for marking it read", async () => {
    const sender = pages[DEVICES_EACH];
    // The first message a page opens from a person: it reads that person's key log once
    await deliver(sender, "the first");
    const counts: number[] = [];
    const seen = new Map<string, number>();
    for (let n = 0; n < MESSAGES; n++) {
      for (const requests of await deliver(sender, `message ${n}`)) {
        counts.push(requests.length);
        for (const r of requests) seen.set(r, (seen.get(r) ?? 0) + 1);
      }
    }
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    console.log(`requests per open page per message: mean ${mean.toFixed(2)}, most ${Math.max(...counts)}`);
    console.log([...seen].map(([r, n]) => `  ${(n / counts.length).toFixed(2)} ${r}`).join("\n"));
    expect(Math.max(...counts)).toBe(0);
    // A page with the channel on screen then writes its read marker: a send of its own, which does not grow with the group either
    const reader = pages[0];
    reader.requests.length = 0;
    reader.heard.length = 0;
    for (const page of pages) page.heard.length = 0;
    await reader.engine.channels.markRead(SERVER, CHANNEL);
    console.log(`requests of the page that marks it read: ${reader.requests.length}\n  ${reader.requests.join("\n  ")}`);
    expect(reader.requests.length).toBeLessThanOrEqual(5);
    // The person's other devices take the marker from the event, with no request either
    for (const page of pages.slice(0, DEVICES_EACH)) {
      page.requests.length = 0;
      for (const event of page.heard) await answer(page, event);
      expect(page.requests, page.userId).toEqual([]);
      expect((await page.engine.dm.markers())[CHANNEL], page.userId).toBeGreaterThan(0);
    }
    for (const page of pages) {
      const texts = (await page.engine.channels.messages(SERVER, CHANNEL)).map((m) => m.text);
      expect(texts, page.userId).toEqual(["the first", "message 0", "message 1", "message 2"]);
    }
  }, 900_000);
});
