import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every line of a server's log is kept, so an act a person can repeat without end must be counted (MODERATION_RATE). Removing and banning
 * somebody are left out on purpose: they need that person to be a member each time, and must work when the rest has been used up.
 */
const ROUTES = join(process.cwd(), "src/app/api/servers/[id]");
const COUNTED: [file: string, handler: string][] = [
  ["members/[memberId]/timeout/route.ts", "PUT"],
  ["members/[memberId]/timeout/route.ts", "DELETE"],
  ["members/[memberId]/route.ts", "PATCH"],
  ["invite/regenerate/route.ts", "POST"],
  ["transfer/route.ts", "POST"],
  ["e2ee/restart/route.ts", "POST"],
  ["bans/[userId]/route.ts", "DELETE"],
];
const FREE: [file: string, handler: string][] = [
  ["members/[memberId]/ban/route.ts", "POST"],
  ["members/[memberId]/route.ts", "DELETE"],
];

function handler(file: string, name: string): string {
  const source = readFileSync(join(ROUTES, file), "utf8");
  const start = source.indexOf(`export const ${name} `);
  expect(start).toBeGreaterThan(-1);
  const next = source.indexOf("\nexport const ", start + 1);
  return source.slice(start, next === -1 ? undefined : next);
}

describe("what an owner or a moderator may repeat", () => {
  it.each(COUNTED)("%s %s is counted before anything is written", (file, name) => {
    const body = handler(file, name);
    const counted = body.indexOf('storedRateRefusal("moderation", user.id, MODERATION_RATE)');
    expect(counted).toBeGreaterThan(-1);
    expect(counted).toBeLessThan(body.indexOf("writeAudit("));
  });

  it.each(FREE)("%s %s is never held back", (file, name) => {
    expect(handler(file, name)).not.toContain("storedRateRefusal");
  });
});
