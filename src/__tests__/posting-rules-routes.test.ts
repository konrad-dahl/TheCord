// @vitest-environment node
// Every route that changes something in a channel or an encrypted group is listed here, with whether it is a way to post. One that
// is must ask what a send asks: may this person post here, and are they timed out. A new route fails this until somebody has
// decided which it is, so the encrypted half cannot fall behind the readable one unnoticed.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const API = path.resolve(__dirname, "../app/api");
const ROOTS = ["e2ee", path.join("servers", "[id]", "channels")];
const CHANNEL = "servers/[id]/channels/[channelId]";

/** The routes that put something in front of other people: each asks both rules. */
const POSTS = [
  "e2ee/groups/[groupId]/messages",
  `${CHANNEL}/attachments`,
  `${CHANNEL}/messages`,
  `${CHANNEL}/messages/[messageId]`,
  `${CHANNEL}/messages/[messageId]/reactions`,
  `${CHANNEL}/typing`,
];

/** The others, and why neither rule, or not both, belongs on them. */
const NOT_POSTS: Record<string, string> = {
  "e2ee/blobs/[id]": "takes away the caller's own stored bytes",
  "e2ee/devices": "registers the caller's device",
  "e2ee/devices/[deviceId]": "revokes the caller's device",
  "e2ee/devices/[deviceId]/key-packages": "publishes the caller's own keys",
  "e2ee/direct/[conversationId]": "opens a direct conversation, which has no server",
  "e2ee/enrolments": "asks for one of the caller's devices to be let in",
  "e2ee/enrolments/[id]": "drops the caller's own request",
  "e2ee/enrolments/[id]/approve": "the caller lets their own device in",
  "e2ee/groups": "makes a group; owners and moderators only",
  "e2ee/groups/[groupId]/blobs": "stores bytes nobody is told of until a message names them, and the message route asks",
  "e2ee/groups/[groupId]/commits": "changes who is in the group, under its own rule",
  "e2ee/groups/[groupId]/cursor": "how far the caller's device has read",
  "e2ee/groups/[groupId]/pending-joins": "asks for the caller's device to be added",
  "e2ee/groups/[groupId]/pending-joins/[deviceId]": "drops a request to be added",
  "e2ee/key-log": "the caller's own identity log",
  "e2ee/push": "the caller's own push subscription",
  "e2ee/recovery": "the caller's own recovery",
  "e2ee/recovery/blob": "the caller's own recovery",
  "e2ee/recovery/passkeys/[passkeyId]": "the caller's own recovery",
  "e2ee/self-group": "the group of the caller's own devices",
  "e2ee/users/[userId]/key-packages/claim": "takes a key package, to add a device to a group",
  "e2ee/welcomes/[id]": "drops a welcome the caller's device has taken",
  "servers/[id]/channels": "channel settings, with their own role rules",
  [CHANNEL]: "channel settings, with their own role rules",
  [`${CHANNEL}/messages/[messageId]/pin`]: "pinning, with its own role rule",
  [`${CHANNEL}/messages/[messageId]/reactions/[emoji]`]: "takes the caller's own reaction off",
  [`${CHANNEL}/read`]: "the caller's own read marker",
  [`${CHANNEL}/voice`]: "joins voice, which asks about a time-out; speaking writes nothing a read-only server holds back",
};

function routes(dir: string): string[] {
  return readdirSync(path.join(API, dir), { withFileTypes: true }).flatMap((entry) => {
    const inside = path.join(dir, entry.name);
    if (entry.isDirectory()) return routes(inside);
    return entry.name === "route.ts" ? [inside] : [];
  });
}
const source = (route: string) => readFileSync(path.join(API, route, "route.ts"), "utf8");
const changing = ROOTS.flatMap(routes)
  .filter((file) => /export (const|async function) (POST|PUT|PATCH|DELETE)\b/.test(readFileSync(path.join(API, file), "utf8")))
  .map((file) => path.dirname(file).split(path.sep).join("/"))
  .sort();

describe("the routes that change a channel or an encrypted group", () => {
  it("are each listed as a way to post or not, and the list names no route that is gone", () => {
    expect(changing).toEqual([...POSTS, ...Object.keys(NOT_POSTS)].sort());
  });

  it.each(POSTS)("%s asks whether the person may post and whether they are timed out", (route) => {
    expect(source(route)).toMatch(/\bcanPost\(/);
    expect(source(route)).toMatch(/\btimeoutRefusal\(/);
  });
});
