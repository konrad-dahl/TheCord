// @vitest-environment node
// The shape of the end-to-end routes, read from their source: every one asks who is calling through the gate that includes the second
// factor, before the flag and before any data; every one that changes something is behind the origin guard; every [param] route
// checks its ids; and the list of routes is the one in docs/routes.md, so none is added without being named there.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const API = join(__dirname, "../app/api/e2ee");
function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? routeFiles(join(dir, e.name)) : e.name === "route.ts" ? [join(dir, e.name)] : []));
}
const routes = routeFiles(API).map((file) => ({ file, path: "/api/e2ee/" + relative(API, join(file, "..")).split(sep).join("/"), source: readFileSync(file, "utf8") }));

const EXPECTED = [
  "DELETE /api/e2ee/blobs/[id]",
  "DELETE /api/e2ee/devices/[deviceId]",
  "DELETE /api/e2ee/enrolments/[id]",
  "DELETE /api/e2ee/groups/[groupId]/pending-joins/[deviceId]",
  "DELETE /api/e2ee/push",
  "DELETE /api/e2ee/recovery/passkeys/[passkeyId]",
  "DELETE /api/e2ee/welcomes/[id]",
  "GET /api/e2ee/blobs/[id]",
  "GET /api/e2ee/devices",
  "GET /api/e2ee/direct",
  "GET /api/e2ee/devices/[deviceId]/key-packages",
  "GET /api/e2ee/enrolments",
  "GET /api/e2ee/enrolments/[id]",
  "GET /api/e2ee/groups",
  "GET /api/e2ee/groups/[groupId]",
  "GET /api/e2ee/groups/[groupId]/commits",
  "GET /api/e2ee/groups/[groupId]/messages",
  "GET /api/e2ee/groups/[groupId]/pending-joins",
  "GET /api/e2ee/servers/[serverId]/groups",
  "GET /api/e2ee/recovery",
  "GET /api/e2ee/push",
  "GET /api/e2ee/self-group",
  "GET /api/e2ee/users/[userId]/devices",
  "GET /api/e2ee/users/[userId]/key-log",
  "GET /api/e2ee/welcomes",
  "POST /api/e2ee/devices",
  "POST /api/e2ee/devices/[deviceId]/key-packages",
  "POST /api/e2ee/enrolments",
  "POST /api/e2ee/enrolments/[id]/approve",
  "POST /api/e2ee/groups",
  "POST /api/e2ee/groups/[groupId]/blobs",
  "POST /api/e2ee/groups/[groupId]/commits",
  "POST /api/e2ee/groups/[groupId]/messages",
  "POST /api/e2ee/groups/[groupId]/pending-joins",
  "POST /api/e2ee/key-log",
  "POST /api/e2ee/recovery",
  "POST /api/e2ee/recovery/blob",
  "POST /api/e2ee/users/[userId]/key-packages/claim",
  "PUT /api/e2ee/direct/[conversationId]",
  "PUT /api/e2ee/groups/[groupId]/cursor",
  "PUT /api/e2ee/push",
  "PUT /api/e2ee/recovery/passkeys/[passkeyId]",
  "PUT /api/e2ee/self-group",
];
const handlers = routes.flatMap((r) => [...r.source.matchAll(/^export (?:const|async function) (GET|POST|PUT|PATCH|DELETE)\b/gm)].map((m) => ({ ...r, method: m[1] })));

describe("the routes under /api/e2ee", () => {
  it("ask for a proof of the second factor younger than ten minutes where a person is enrolled, a device is registered or the recovery is written or released", () => {
    // the source of one handler: from its export to the next one
    const own = (h: (typeof handlers)[number]) => h.source.split(new RegExp(`^export (?:const|async function) ${h.method}\\b`, "m"))[1].split(/^export /m)[0];
    const stepUp = handlers.filter((h) => /await requireFreshProof\(/.test(own(h)));
    expect(stepUp.map((h) => `${h.method} ${h.path}`).sort()).toEqual(
      [
        "DELETE /api/e2ee/recovery/passkeys/[passkeyId]",
        "POST /api/e2ee/devices",
        "POST /api/e2ee/enrolments",
        "POST /api/e2ee/enrolments/[id]/approve",
        "POST /api/e2ee/recovery",
        "POST /api/e2ee/recovery/blob",
        "PUT /api/e2ee/recovery/passkeys/[passkeyId]",
      ].sort(),
    );
    // each asks after the flag and before it touches data or reads the body
    for (const h of stepUp) {
      const part = own(h);
      expect(part.indexOf("await requireFreshProof("), `${h.method} ${h.path}`).toBeGreaterThan(part.indexOf("e2eeOff()"));
      expect(part.indexOf("await requireFreshProof("), `${h.method} ${h.path}`).toBeLessThan(part.search(/prisma\.|readJson\(/));
    }
  });

  it("are the ones named, and no others", () => {
    expect(handlers.map((h) => `${h.method} ${h.path}`).sort()).toEqual([...EXPECTED].sort());
  });

  it("are all named in docs/routes.md", () => {
    const doc = readFileSync(join(__dirname, "../../docs/routes.md"), "utf8");
    for (const name of EXPECTED) expect(doc, name).toContain(name.replace(/^\w+ /, ""));
  });

  it("ask for the person through getAcceptedUser first (the second factor, then the terms), then check the flag, then touch data", () => {
    for (const { path, source } of routes) {
      expect(source, path).not.toMatch(/getAuthenticatedUser\(/);
      // every handler in the file has its own gate and its own flag check, ahead of its first use of data
      const parts = source.split(/^export (?:const|async function) /m).slice(1);
      for (const part of parts) {
        expect(part.indexOf("await getAcceptedUser("), path).toBeGreaterThan(-1);
        expect(part.indexOf("e2eeOff()"), path).toBeGreaterThan(part.indexOf("await getAcceptedUser("));
        const first = part.search(/prisma\.|liveDevice\(|groupFor\(|sharesServer\(|readJson\(|readOptionalBody\(|readBytesUpTo\(/);
        // a handler that touches no data (the key a browser subscribes with is read from the environment) has nothing to come after the flag
        if (first !== -1) expect(first, path).toBeGreaterThan(part.indexOf("e2eeOff()"));
      }
    }
  });

  it("put every handler that changes something behind guardMutation, and nothing that only reads", () => {
    for (const h of handlers) {
      const line = h.source.match(new RegExp(`^export (?:const|async function) ${h.method}\\b.*$`, "m"))![0];
      expect(/guardMutation\(/.test(line), `${h.method} ${h.path}`).toBe(h.method !== "GET");
    }
  });

  it("take the blob upload as a raw body under the guard's upload mode, and every other body as JSON", () => {
    const upload = handlers.filter((h) => /\{ upload: true \}/.test(h.source));
    expect(upload.map((h) => `${h.method} ${h.path}`)).toEqual(["POST /api/e2ee/groups/[groupId]/blobs"]);
  });

  it("check the ids in the address on every route that has one", () => {
    for (const h of handlers.filter((x) => x.path.includes("["))) expect(h.source, `${h.method} ${h.path}`).toContain("withStorableParams(");
  });
});
