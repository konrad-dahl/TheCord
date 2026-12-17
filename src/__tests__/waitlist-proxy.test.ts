// @vitest-environment node
// The proxy gives a browser its own id cookie only when the request carries a valid session, on pages and on /api. A visitor who only
// reads the public pages gets no cookie, and the newsletter sign-up never sets one, signed in or not.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ signedIn: false }));
vi.mock("@/lib/session-proxy", () => ({
  createSessionProxy: () => ({
    withMiddleware:
      (handler: (request: NextRequest, event: unknown, session: { signedIn: boolean }) => Response) =>
      async (request: NextRequest) =>
        handler(request, {}, { signedIn: session.signedIn }),
  }),
}));

const { default: proxy } = await import("@/proxy");
const event = {} as never;
const PATHS = ["/api/health", "/", "/en", "/integritet", "/en/privacy", "/servers"];

beforeEach(() => {
  session.signedIn = false;
});

describe("the browser cookie", () => {
  it("is not set on a request to /api/waitlist, signed in or not", async () => {
    for (const signedIn of [false, true]) {
      session.signedIn = signedIn;
      const response = await proxy(new NextRequest("http://localhost:3000/api/waitlist", { method: "POST" }), event);
      expect(response!.headers.get("set-cookie"), String(signedIn)).toBeNull();
    }
  });

  it("is not set for a visitor with no session, on a page or on an API route", async () => {
    for (const path of PATHS) {
      const response = await proxy(new NextRequest(`http://localhost:3000${path}`), event);
      expect(response!.headers.get("set-cookie"), path).toBeNull();
    }
  });

  it("is set on the first request that carries a session, a page or an API route", async () => {
    session.signedIn = true;
    for (const path of PATHS) {
      const response = await proxy(new NextRequest(`http://localhost:3000${path}`), event);
      expect(response!.headers.get("set-cookie"), path).toMatch(/^tc_browser=[0-9a-f]{32};/);
    }
  });

  it("is not set again for a browser that already has one", async () => {
    session.signedIn = true;
    const request = new NextRequest("http://localhost:3000/servers", { headers: { cookie: `tc_browser=${"a".repeat(32)}` } });
    expect((await proxy(request, event))!.headers.get("set-cookie")).toBeNull();
  });
});

describe("the browser id on the request headers", () => {
  const forwarded = (response: Response) => response.headers.get("x-middleware-request-x-tc-browser");

  it("goes to the route with a session, the same value the cookie carries", async () => {
    session.signedIn = true;
    const response = (await proxy(new NextRequest("http://localhost:3000/servers"), event))!;
    const cookie = /^tc_browser=([0-9a-f]{32});/.exec(response.headers.get("set-cookie") ?? "")?.[1];
    expect(cookie).toBeDefined();
    expect(forwarded(response)).toBe(cookie);
  });

  it("is dropped for a visitor, and a value a caller sends never gets through", async () => {
    const response = (await proxy(new NextRequest("http://localhost:3000/", { headers: { "x-tc-browser": "f".repeat(32) } }), event))!;
    expect(forwarded(response)).toBeNull();
    expect(response.headers.get("x-middleware-override-headers") ?? "").not.toContain("x-tc-browser");
  });
});
