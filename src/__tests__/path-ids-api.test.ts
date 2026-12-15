// @vitest-environment node
// An id with a NUL byte in the address answers 404 JSON on every route that has a dynamic segment, never 500. The routes
// are found from the folder (a new one is covered without an edit here), the database and the session are stand-ins that
// blow up when touched (Postgres refuses the NUL byte with 22021), so only the shared guard can produce the 404.
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, { get: () => { throw new Error("invalid byte sequence for encoding UTF8: 0x00"); } }),
}));
vi.mock("@/lib/auth", () => ({
  getAuthenticatedUser: async () => ({ id: "u1" }),
  getAcceptedUser: async () => ({ user: { id: "u1" }, refusal: null }),
  isServerMember: async () => { throw new Error("22021"); },
}));

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const modules = import.meta.glob("/src/app/api/**/route.ts") as Record<string, () => Promise<Record<string, unknown>>>;
const dynamicRoutes = Object.entries(modules).filter(([path]) => path.includes("["));

type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function call(path: string, handler: Handler, method: string, params: Record<string, string>) {
  const url = path.replace("/src/app", "http://localhost").replace("/route.ts", "").replace(/\[(\w+)\]/g, (_, name) => encodeURIComponent(params[name]));
  const request = new NextRequest(url, { method, ...(method === "GET" || method === "DELETE" ? {} : { body: "{}", headers: { "content-type": "application/json" } }) });
  try {
    return await handler(request, { params: Promise.resolve(params) });
  } catch {
    return null; // the handler reached the database: the guard did not stand in front
  }
}

const cases = dynamicRoutes.flatMap(([path, load]) => {
  const names = [...path.matchAll(/\[(\w+)\]/g)].map((m) => m[1]);
  return names.flatMap((name) =>
    ["\u0000", "abc\u0000def", "abc\u0000"].map((bad) => ({ path, load, names, name, bad })),
  );
});

describe("an address whose id holds a NUL byte", () => {
  it("finds the dynamic routes", () => {
    expect(dynamicRoutes.length).toBeGreaterThanOrEqual(26);
  });

  it.each(cases.map((c) => [`${c.path} ${c.name}=${JSON.stringify(c.bad)}`, c] as const))("%s answers 404 JSON for every method", async (_label, c) => {
    const mod = await c.load();
    const exported = METHODS.filter((m) => typeof mod[m] === "function");
    expect(exported.length).toBeGreaterThan(0);
    for (const method of exported) {
      const params = Object.fromEntries(c.names.map((n) => [n, n === c.name ? c.bad : "ok1"]));
      const response = await call(c.path, mod[method] as Handler, method, params);
      expect(response, `${method} reached the database`).not.toBeNull();
      expect(response!.status, `${method}`).toBe(404);
      expect(response!.headers.get("content-type")).toContain("application/json");
      expect(await response!.json()).toEqual({ error: "Not found" });
    }
  });

  it("lets a clean id through to the handler (the stand-in database then throws)", async () => {
    const mod = await dynamicRoutes.find(([path]) => path === "/src/app/api/servers/[id]/channels/route.ts")![1]();
    const response = await call("/src/app/api/servers/[id]/channels/route.ts", mod.GET as Handler, "GET", { id: "ok1" });
    expect(response === null || response.status !== 404).toBe(true);
  });
});
