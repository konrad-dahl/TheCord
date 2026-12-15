// @vitest-environment node
// The proxy gives a browser its own id cookie the first time it sees it, on pages and on /api. The newsletter sign-up is the
// exception: it sets no cookie at all, so a visitor who only signs up carries nothing home from the route.
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@konrad-dahl/clerk-kit/next", () => ({
  createClerkProxy: () => ({ withMiddleware: (middleware: (request: NextRequest) => Response) => async (request: NextRequest) => middleware(request) }),
}));

const { default: proxy } = await import("@/proxy");
const event = {} as never;

describe("the browser cookie", () => {
  it("is not set on a request to /api/waitlist,", async () => {
    const response = await proxy(new NextRequest("http://localhost:3000/api/waitlist", { method: "POST" }), event);
    expect(response!.headers.get("set-cookie")).toBeNull();
  });

  it("is set on any other first request, an API route included", async () => {
    for (const path of ["/api/health", "/", "/en"]) {
      const response = await proxy(new NextRequest(`http://localhost:3000${path}`), event);
      expect(response!.headers.get("set-cookie"), path).toMatch(/^tc_browser=[0-9a-f]{32};/);
    }
  });
});
