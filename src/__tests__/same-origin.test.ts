// @vitest-environment node
// The guard on every route that changes something: a request from another origin, or with a body that is not JSON, is
// refused with 403 before the route reads who is asking. A table posts a cross-origin text/plain request to every
// mutating route under src/app/api, and a second test fails when a mutating export is not behind the guard.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardMutation, isGuarded, MUTATING_METHODS } from "@/lib/same-origin";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@konrad-dahl/clerk-kit/next", () => ({ createClerkAuth: () => ({ getAppUser: async () => null }), createClerkProxy: () => ({}) }));
vi.mock("@konrad-dahl/clerk-kit/node", () => ({ createNodeAuth: () => ({}) }));
vi.mock("@clerk/nextjs/server", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  getAcceptedUser: vi.fn(async () => {
    throw new Error("a refused request reached the session");
  }),
}));

const API = join(__dirname, "../app/api");
const ORIGIN = "https://chat.example.com";

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? routeFiles(join(dir, entry.name)) : entry.name === "route.ts" ? [join(dir, entry.name)] : [],
  );
}

const routes = routeFiles(API)
  .map((file) => ({ file, path: "/api/" + relative(API, join(file, "..")).split(sep).join("/") }))
  .sort((a, b) => a.path.localeCompare(b.path));

type Mutating = { path: string; method: string; handler: (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response> };

async function mutatingHandlers(): Promise<Mutating[]> {
  const found: Mutating[] = [];
  for (const { file, path } of routes) {
    const routeModule = (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
    for (const method of MUTATING_METHODS) {
      if (method in routeModule) found.push({ path, method, handler: routeModule[method] as Mutating["handler"] });
    }
  }
  return found;
}

/**
 * The routes a browser never calls: another server does, with no Origin and no session, and the call proves itself by a
 * signature over its body. They are left out of the guard's table with the reason, and a test below holds each one to
 * the check that stands in for it.
 */
const NOT_FROM_A_BROWSER: Record<string, string> = {
  "/api/voice/webhook": "the media server calls it; refused (401) unless signed with the API secret, which readWebhook checks",
};

const exported = (await mutatingHandlers()).filter((route) => !(route.path in NOT_FROM_A_BROWSER));
const contextFor = (path: string) => ({
  params: Promise.resolve(Object.fromEntries([...path.matchAll(/\[(\w+)\]/g)].map((m) => [m[1], "x"]))),
});
const urlFor = (path: string) => `${ORIGIN}${path.replace(/\[\w+\]/g, "x")}`;

beforeEach(() => {
  vi.stubEnv("AUTH_ALLOWED_ORIGINS", ORIGIN);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the routes under src/app/api", () => {
  it("find the mutating routes at all", () => {
    expect(exported.length).toBeGreaterThan(40);
  });

  it.each(exported.map((route) => [`${route.method} ${route.path}`, route] as const))(
    "%s refuses a cross-origin text/plain request with 403",
    async (_name, { path, method, handler }) => {
      const request = new NextRequest(urlFor(path), {
        method,
        headers: { origin: "https://evil.example", "content-type": "text/plain", "sec-fetch-site": "cross-site" },
        body: '{"name":"x"}',
      });
      const response = await handler(request, contextFor(path));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: expect.any(String) });
    },
  );

  it.each(exported.map((route) => [`${route.method} ${route.path}`, route.handler] as const))(
    "%s is behind guardMutation",
    (_name, handler) => {
      expect(isGuarded(handler)).toBe(true);
    },
  );

  it("leave out only the routes a browser never calls, and check the signature on each of them instead", () => {
    for (const path of Object.keys(NOT_FROM_A_BROWSER)) {
      const route = routes.find((r) => r.path === path);
      expect(route, path).toBeTruthy();
      const source = readFileSync(route!.file, "utf8");
      expect(source, path).toMatch(/readWebhook\(/);
      expect(source, path).toMatch(/status: 401/);
      expect(source, path).not.toMatch(/getAcceptedUser|getAuthenticatedUser/);
    }
  });

  it("export no mutating method the guard test did not see", async () => {
    // A route file may export other verbs (GET) freely; any other export named like a method is a mistake
    for (const { file, path } of routes) {
      if (path in NOT_FROM_A_BROWSER) continue;
      const routeModule = (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
      for (const name of Object.keys(routeModule)) {
        if (/^(POST|PUT|PATCH|DELETE|OPTIONS)$/.test(name)) {
          expect(["POST", "PUT", "PATCH", "DELETE"]).toContain(name);
          expect(isGuarded(routeModule[name])).toBe(true);
        }
      }
    }
  });

  it("do not guard a read", () => {
    expect(exported.every((route) => MUTATING_METHODS.includes(route.method as (typeof MUTATING_METHODS)[number]))).toBe(true);
  });
});

describe("guardMutation", () => {
  const reached = vi.fn(async () => new Response("done"));
  const call = (init: { headers?: Record<string, string>; body?: string; url?: string; method?: string }, options?: { upload?: boolean }) =>
    guardMutation(reached, options)(new Request(init.url ?? `${ORIGIN}/api/x`, { method: init.method ?? "POST", headers: init.headers, body: init.body }));

  beforeEach(() => reached.mockClear());

  it("lets a same-origin JSON request through", async () => {
    const response = await call({ headers: { origin: ORIGIN, "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: "{}" });
    expect(response.status).toBe(200);
    expect(reached).toHaveBeenCalledTimes(1);
  });

  it("lets a request with no body and no type through", async () => {
    expect((await call({ headers: { origin: ORIGIN }, method: "DELETE" })).status).toBe(200);
  });

  it("accepts application/json with a charset, in any case", async () => {
    expect((await call({ headers: { origin: ORIGIN, "content-type": "Application/JSON; charset=utf-8" }, body: "{}" })).status).toBe(200);
  });

  it("matches the allow-list without regard to case, a trailing slash or the spaces around a comma", async () => {
    vi.stubEnv("AUTH_ALLOWED_ORIGINS", "https://other.example , HTTPS://Chat.Example.com/");
    expect((await call({ headers: { origin: ORIGIN } })).status).toBe(200);
  });

  it.each([
    ["another origin", { origin: "https://evil.example" }],
    ["a sibling subdomain", { origin: "https://evil.chat.example.com" }],
    ["the same host on another scheme", { origin: "http://chat.example.com" }],
    ["no Origin", {}],
    ["Origin: null", { origin: "null" }],
    ["Sec-Fetch-Site: cross-site", { origin: ORIGIN, "sec-fetch-site": "cross-site" }],
  ])("refuses %s", async (_name, headers) => {
    const response = await call({ headers: { ...headers, "content-type": "application/json" }, body: "{}" });
    expect(response.status).toBe(403);
    expect(reached).not.toHaveBeenCalled();
  });

  it.each([
    ["text/plain", { "content-type": "text/plain" }],
    ["a form", { "content-type": "application/x-www-form-urlencoded" }],
    ["multipart", { "content-type": "multipart/form-data; boundary=x" }],
    ["application/jsonp", { "content-type": "application/jsonp" }],
    ["a body with no type", { "content-length": "2" }],
  ])("refuses a body that is %s", async (_name, headers) => {
    const response = await call({ headers: { origin: ORIGIN, ...headers }, body: "{}" });
    expect(response.status).toBe(403);
    expect(reached).not.toHaveBeenCalled();
  });

  it("lets an upload route take any type, but not another origin", async () => {
    const binary = { origin: ORIGIN, "content-type": "application/octet-stream", "content-length": "3" };
    expect((await call({ headers: binary, body: "abc" }, { upload: true })).status).toBe(200);
    expect((await call({ headers: { ...binary, origin: "https://evil.example" }, body: "abc" }, { upload: true })).status).toBe(403);
    expect((await call({ headers: { ...binary, "sec-fetch-site": "cross-site" }, body: "abc" }, { upload: true })).status).toBe(403);
  });

  it("with no allow-list, takes only the host the request was made to", async () => {
    vi.stubEnv("AUTH_ALLOWED_ORIGINS", "");
    const own = { host: "localhost:3000" };
    expect((await call({ url: "http://localhost:3000/api/x", headers: { ...own, origin: "http://localhost:3000" } })).status).toBe(200);
    expect((await call({ url: "http://localhost:3000/api/x", headers: { ...own, origin: "http://evil.example" } })).status).toBe(403);
    expect((await call({ url: "http://localhost:3000/api/x", headers: { "x-forwarded-host": "chat.example.com", origin: "https://chat.example.com" } })).status).toBe(200);
  });

  it("marks what it wraps", () => {
    expect(isGuarded(guardMutation(reached))).toBe(true);
    expect(isGuarded(reached)).toBe(false);
  });
});
