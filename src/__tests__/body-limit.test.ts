// @vitest-environment node
// What a visitor can make the app hold in memory before it knows who they are. Next copies a request body for the proxy,
// up to proxyClientMaxBodySize, so that number is the cost of every request: it is 1 MB, the proxy refuses a request that
// says it is bigger, and the four upload routes, which take up to 25 MB, are outside the proxy and ask who is calling
// before they read a byte.
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, session, clerk, clerkAuth, nodeAuth } = await vi.hoisted(async () => {
  const { createFakeFilesDb } = await import("./fake-files-db");
  return {
    db: createFakeFilesDb(),
    session: { userId: null as string | null },
    clerk: { runs: 0 },
    clerkAuth: { auth: vi.fn(async () => { throw new Error("Clerk can't detect usage of the proxy"); }) },
    nodeAuth: { authenticate: vi.fn() },
  };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }));
vi.mock("@clerk/nextjs/server", () => clerkAuth);
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/session-proxy", () => ({
  createSessionProxy: () => ({
    withMiddleware: () => () => {
      clerk.runs += 1;
      return NextResponse.next();
    },
  }),
}));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({
  createClerkAuth: () => ({ getAppUser: async () => null }),
}));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({ createNodeAuth: () => nodeAuth }));

import { pathToRegexp } from "next/dist/compiled/path-to-regexp";
import { getCloneableBody } from "next/dist/server/body-streams";
import bytes from "next/dist/compiled/bytes";
import nextConfig from "../../next.config";
import proxy, { config } from "@/proxy";
import { getAcceptedUser } from "@/lib/auth";
import { E2EE_TERMS_VERSION, TERMS_VERSION } from "@/lib/terms";
import { encryptedFileSize } from "@/lib/e2ee-server/files";
import { MAX_BODY_BYTES } from "@/lib/body-limit";
import { MAX_FILE_BYTES } from "@/lib/attachments";
import { POST as UPLOAD_TO_CHANNEL } from "@/app/api/servers/[id]/channels/[channelId]/attachments/route";

const MB = 1024 * 1024;
const request = (path: string, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${path}`, { method: "POST", headers });

describe("the size Next copies for the proxy", () => {
  it("is 1 MB, the number the proxy refuses above", () => {
    expect(bytes.parse(String(nextConfig.experimental?.proxyClientMaxBodySize))).toBe(MAX_BODY_BYTES);
    expect(MAX_BODY_BYTES).toBe(MB);
  });

  it("holds at most that much of a 5 MB request that does not stop to ask", async () => {
    const limit = bytes.parse(String(nextConfig.experimental?.proxyClientMaxBodySize));
    let copied = -1;
    const server = createServer(async (req, res) => {
      // What Next does for a request the proxy runs on: copy the body as it arrives, up to the limit
      const body = getCloneableBody(req, limit);
      const stream = body.cloneBodyStream();
      let size = 0;
      for await (const chunk of stream) size += (chunk as Buffer).length;
      copied = size;
      res.end("done");
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const { port } = server.address() as { port: number };
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const five = Buffer.alloc(5 * MB, 0x61);
      const res = await fetch(`http://127.0.0.1:${port}/api/anything`, { method: "POST", body: five });
      expect(await res.text()).toBe("done");
      warn.mockRestore();
      expect(copied).toBeLessThanOrEqual(MB);
      expect(copied).toBeLessThan(5 * MB);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("the proxy", () => {
  beforeEach(() => {
    clerk.runs = 0;
  });

  it("refuses a 5 MB request from someone who is not signed in before Clerk is asked anything", async () => {
    const res = await proxy(request("/api/servers", { "content-length": String(5 * MB) }), {} as never);
    expect((res as Response).status).toBe(413);
    expect((res as Response).headers.get("connection")).toBe("close");
    expect(clerk.runs).toBe(0);
  });

  it("refuses a 5 MB request on a route that takes JSON, and one just over 1 MB", async () => {
    for (const size of [5 * MB, MB + 1]) {
      const res = await proxy(request("/api/servers/s1/channels/c1/messages", { "content-length": String(size) }), {} as never);
      expect((res as Response).status).toBe(413);
    }
    expect(clerk.runs).toBe(0);
  });

  it("lets a request of 1 MB or less through to Clerk", async () => {
    await proxy(request("/api/servers", { "content-length": String(MB) }), {} as never);
    await proxy(request("/api/servers", { "content-length": "42" }), {} as never);
    await proxy(request("/api/servers"), {} as never);
    expect(clerk.runs).toBe(3);
  });
});

describe("the routes the proxy runs on", () => {
  const matches = (path: string) => pathToRegexp(config.matcher[0]).test(path);

  it.each([
    "/api/servers/s1/channels/c1/attachments",
    "/api/conversations/conv1/attachments",
    "/api/user/avatar",
    "/api/servers/s1/icon",
    "/api/user/avatar/",
    "/api/servers/s1/channels/c1/attachments/",
  ])("is not %s, an upload route", (path) => {
    expect(matches(path)).toBe(false);
  });

  it.each([
    "/",
    "/en/servers/s1",
    "/api/servers",
    "/api/servers/s1",
    "/api/servers/s1/channels/c1/messages",
    "/api/servers/s1/channels/c1/attachments/extra",
    "/api/servers/s1/icon/extra",
    "/api/servers/s1/channels/c1/typing",
    "/api/conversations/conv1/messages",
    "/api/conversations/conv1",
    "/api/attachments/a1",
    "/api/pictures/p1",
    "/api/user/export",
    "/api/user/avatar/more",
    "/api/me/notification-import",
    "/sw.js",
  ])("is %s", (path) => {
    expect(matches(path)).toBe(true);
  });

  it("is not Next's own assets", () => {
    expect(matches("/_next/static/chunk.js")).toBe(false);
  });
});

describe("outside the proxy", () => {
  beforeEach(() => {
    nodeAuth.authenticate.mockReset();
    clerkAuth.auth.mockClear();
  });

  it("reads the session from the request's headers and never calls Clerk's auth()", async () => {
    nodeAuth.authenticate.mockResolvedValue({ id: "alice", termsVersion: TERMS_VERSION });
    const headers = new Headers({ cookie: "__session=token" });
    await getAcceptedUser(headers, { outsideProxy: true });
    expect(nodeAuth.authenticate).toHaveBeenCalledWith(headers);
    expect(clerkAuth.auth).not.toHaveBeenCalled();
  });

  it("answers a request with no session as signed out, so the route's own 401 applies", async () => {
    nodeAuth.authenticate.mockResolvedValue(null);
    expect(await getAcceptedUser(new Headers(), { outsideProxy: true })).toEqual({ user: null, refusal: null });
  });
});

describe("the upload routes", () => {
  let dir: string;
  const savedDir = process.env.UPLOADS_DIR;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "thecord-body-"));
    process.env.UPLOADS_DIR = dir;
    db.reset();
    db.addUser("alice", "Alice");
    db.addServer("s1", "alice");
    db.addChannel("c1", "s1");
    db.join("alice", "s1", "OWNER");
    session.userId = null;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (savedDir === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = savedDir;
    await rm(dir, { recursive: true, force: true });
  });

  const upload = (length: number) => {
    const chunk = new Uint8Array(64 * 1024).fill(0x61);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= length) return controller.close();
        const part = chunk.subarray(0, Math.min(chunk.length, length - sent));
        sent += part.length;
        controller.enqueue(part);
      },
    });
    const req = new NextRequest("http://localhost/api/upload?name=big.txt", {
      method: "POST",
      body,
      headers: { "content-length": String(length) },
      duplex: "half",
    } as RequestInit);
    return { req, sent: () => sent };
  };
  const ctx = { params: Promise.resolve({ id: "s1", channelId: "c1" }) };

  it("takes an encrypted file of 20 MB from a member, asking who it is through the headers and not through the proxy", async () => {
    vi.stubEnv("E2EE_ENABLED", "true");
    nodeAuth.authenticate.mockResolvedValue({ id: "alice", termsVersion: E2EE_TERMS_VERSION });
    // The size bucket a file of 20 MB is padded into
    const size = encryptedFileSize(320);
    const { req } = upload(size);
    const res = await UPLOAD_TO_CHANNEL(req, ctx);
    expect(res.status).toBe(201);
    expect((await res.json()).attachment.size).toBe(size);
    expect(size).toBeGreaterThan(20 * MB);
    expect(size).toBeLessThanOrEqual(MAX_FILE_BYTES);
  });

  it("answers someone who is not signed in 401 without reading a byte of a 20 MB body", async () => {
    nodeAuth.authenticate.mockResolvedValue(null);
    const { req, sent } = upload(20 * MB);
    const res = await UPLOAD_TO_CHANNEL(req, ctx);
    expect(res.status).toBe(401);
    // Streams read ahead by their high-water mark and no more
    expect(sent()).toBeLessThan(MB);
  });
});

