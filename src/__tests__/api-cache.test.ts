// @vitest-environment node
// Every answer from /api is no-store, except the four kinds that say their own Cache-Control: a file on a message, a
// picture and the two live streams. next.config.ts holds the rule; the paths are matched the way Next matches a header
// rule's source (its own path matcher), so the test fails when the rule would miss a path or catch one it should leave.
import { describe, expect, it } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import nextConfig from "../../next.config";
import { API_NO_STORE } from "@/lib/api-cache";

type Rule = { source: string; headers: { key: string; value: string }[] };

async function cacheControlOf(path: string): Promise<string[]> {
  const rules = (await nextConfig.headers!()) as Rule[];
  return rules
    .filter((rule) => getPathMatch(rule.source, { removeUnnamedParams: true, strict: true })(path))
    .flatMap((rule) => rule.headers.filter((header) => header.key === "Cache-Control").map((header) => header.value));
}

describe("Cache-Control on /api", () => {
  it.each([
    "/api/health",
    "/api/conversations",
    "/api/conversations/c1/messages",
    "/api/user/export",
    "/api/user/avatar",
    "/api/servers",
    "/api/servers/join",
    "/api/servers/s1/channels/c1/messages/m1",
    "/api/servers/s1/channels/c1/messages/m1/edits",
    // The upload routes answer JSON, and a path that only starts like a kept one is no exception
    "/api/servers/s1/channels/c1/attachments",
    "/api/conversations/c1/attachments",
    "/api/servers/s1/icon",
    "/api/servers/s1/streaming",
    "/api/me/notification-import",
    "/api/presence",
  ])("is no-store on %s", async (path) => {
    expect(await cacheControlOf(path)).toEqual([API_NO_STORE]);
  });

  it.each(["/api/attachments/a1", "/api/pictures/p1", "/api/me/stream", "/api/servers/s1/stream"])(
    "is left to the route on %s, which sets its own",
    async (path) => {
      expect(await cacheControlOf(path)).toEqual([]);
    },
  );

  it("is not put on a page", async () => {
    expect(await cacheControlOf("/servers")).toEqual([]);
    expect(await cacheControlOf("/en/privacy")).toEqual([]);
  });
});
