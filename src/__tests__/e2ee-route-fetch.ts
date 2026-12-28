// A `fetch` that hands each request of the browser half to the real /api/e2ee route handlers, as a signed-in person: what the engine
// tests that run on the real routes share. The test file mocks the database, the session and the second-factor gate (vi.mock is
// per test file); this holds the table of routes. `intercept` can answer in the server's place, to play one that lies.
import { call, type Who } from "./e2ee-helpers";
import type { Fetch } from "@/lib/e2ee/api";

import * as devices from "@/app/api/e2ee/devices/route";
import * as deviceOne from "@/app/api/e2ee/devices/[deviceId]/route";
import * as keyLog from "@/app/api/e2ee/key-log/route";
import * as userKeyLog from "@/app/api/e2ee/users/[userId]/key-log/route";
import * as recovery from "@/app/api/e2ee/recovery/route";
import * as recoveryBlob from "@/app/api/e2ee/recovery/blob/route";
import * as recoveryPasskey from "@/app/api/e2ee/recovery/passkeys/[passkeyId]/route";
import * as enrolments from "@/app/api/e2ee/enrolments/route";
import * as enrolmentOne from "@/app/api/e2ee/enrolments/[id]/route";
import * as enrolmentApprove from "@/app/api/e2ee/enrolments/[id]/approve/route";
import * as keyPackages from "@/app/api/e2ee/devices/[deviceId]/key-packages/route";
import * as claim from "@/app/api/e2ee/users/[userId]/key-packages/claim/route";
import * as userDevices from "@/app/api/e2ee/users/[userId]/devices/route";
import * as groups from "@/app/api/e2ee/groups/route";
import * as group from "@/app/api/e2ee/groups/[groupId]/route";
import * as commits from "@/app/api/e2ee/groups/[groupId]/commits/route";
import * as messages from "@/app/api/e2ee/groups/[groupId]/messages/route";
import * as cursor from "@/app/api/e2ee/groups/[groupId]/cursor/route";
import * as serverGroups from "@/app/api/e2ee/servers/[serverId]/groups/route";
import * as pending from "@/app/api/e2ee/groups/[groupId]/pending-joins/route";
import * as direct from "@/app/api/e2ee/direct/route";
import * as directOne from "@/app/api/e2ee/direct/[conversationId]/route";
import * as selfGroup from "@/app/api/e2ee/self-group/route";
import * as blobs from "@/app/api/e2ee/groups/[groupId]/blobs/route";
import * as blobOne from "@/app/api/e2ee/blobs/[id]/route";
import * as welcomes from "@/app/api/e2ee/welcomes/route";
import * as welcomeOne from "@/app/api/e2ee/welcomes/[id]/route";

type Route = { pattern: RegExp; names: string[]; module: Record<string, unknown> };
const ROUTES: Route[] = [
  { pattern: /^\/devices$/, names: [], module: devices },
  { pattern: /^\/devices\/([^/]+)$/, names: ["deviceId"], module: deviceOne },
  { pattern: /^\/key-log$/, names: [], module: keyLog },
  { pattern: /^\/users\/([^/]+)\/key-log$/, names: ["userId"], module: userKeyLog },
  { pattern: /^\/recovery$/, names: [], module: recovery },
  { pattern: /^\/recovery\/blob$/, names: [], module: recoveryBlob },
  { pattern: /^\/recovery\/passkeys\/([^/]+)$/, names: ["passkeyId"], module: recoveryPasskey },
  { pattern: /^\/enrolments$/, names: [], module: enrolments },
  { pattern: /^\/enrolments\/([^/]+)$/, names: ["id"], module: enrolmentOne },
  { pattern: /^\/enrolments\/([^/]+)\/approve$/, names: ["id"], module: enrolmentApprove },
  { pattern: /^\/devices\/([^/]+)\/key-packages$/, names: ["deviceId"], module: keyPackages },
  { pattern: /^\/users\/([^/]+)\/devices$/, names: ["userId"], module: userDevices },
  { pattern: /^\/users\/([^/]+)\/key-packages\/claim$/, names: ["userId"], module: claim },
  { pattern: /^\/groups$/, names: [], module: groups },
  { pattern: /^\/groups\/([^/]+)$/, names: ["groupId"], module: group },
  { pattern: /^\/groups\/([^/]+)\/commits$/, names: ["groupId"], module: commits },
  { pattern: /^\/groups\/([^/]+)\/messages$/, names: ["groupId"], module: messages },
  { pattern: /^\/groups\/([^/]+)\/cursor$/, names: ["groupId"], module: cursor },
  { pattern: /^\/groups\/([^/]+)\/pending-joins$/, names: ["groupId"], module: pending },
  { pattern: /^\/servers\/([^/]+)\/groups$/, names: ["serverId"], module: serverGroups },
  { pattern: /^\/direct$/, names: [], module: direct },
  { pattern: /^\/direct\/([^/]+)$/, names: ["conversationId"], module: directOne },
  { pattern: /^\/self-group$/, names: [], module: selfGroup },
  { pattern: /^\/groups\/([^/]+)\/blobs$/, names: ["groupId"], module: blobs },
  { pattern: /^\/blobs\/([^/]+)$/, names: ["id"], module: blobOne },
  { pattern: /^\/welcomes$/, names: [], module: welcomes },
  { pattern: /^\/welcomes\/([^/]+)$/, names: ["id"], module: welcomeOne },
];

/** A `fetch` that hands each request to the real route handler, as `who`. */
export function routeFetch(who: Who, intercept?: (path: string, method: string, response: { status: number; data: unknown }) => { status: number; data: unknown } | void): Fetch {
  return async (input, init) => {
    const url = new URL(input, "http://localhost");
    const path = url.pathname.replace(/^\/api\/e2ee/, "");
    const method = init?.method ?? "GET";
    for (const route of ROUTES) {
      const match = route.pattern.exec(path);
      if (!match) continue;
      const handler = route.module[method];
      if (!handler) continue;
      const params = Object.fromEntries(route.names.map((n, i) => [n, match[i + 1]]));
      const result = await call(handler, who, {
        method,
        url: `http://localhost/api/e2ee${path}${url.search}`,
        params,
        headers: { origin: "http://localhost" },
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
        ...(init?.body instanceof Uint8Array ? { raw: init.body } : {}),
      });
      // Bytes come back as bytes (a blob), everything else as JSON
      if (Buffer.isBuffer(result.data)) return new Response(new Uint8Array(result.data), { status: result.status, headers: { "content-type": "application/octet-stream" } });
      const lied = intercept?.(path, method, { status: result.status, data: result.data }) ?? result;
      return new Response(JSON.stringify(lied.data), { status: lied.status, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
  };
}

