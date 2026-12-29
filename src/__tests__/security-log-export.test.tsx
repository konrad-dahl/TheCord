// @vitest-environment node
// The person's own security log in the data export and in Settings: the export carries it (all 12 months, the kind, the line
// and the time, no id and no hash) and records its own use as a step-up; Settings lists it newest first in both languages
// and says so when it is empty. The export route runs for real over a stand-in database that keeps the log's rows.
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import SecurityLog from "@/components/settings/SecurityLog";

interface Row {
  id: string;
  userId: string;
  kind: string;
  detail: string | null;
  browserHash: string | null;
  createdAt: Date;
}
const log = vi.hoisted(() => ({ rows: [] as Row[] }));

vi.mock("@/lib/stored-limits", async () => (await import("./no-stored-limits")).noStoredLimits());
vi.mock("@/lib/auth", () => {
  const me = vi.fn(async () => ({ id: "u-me", email: "me@example.test", name: "Me" }));
  return { getAuthenticatedUser: me, getVerifiedUser: async () => ({ user: await me(), refusal: null }) };
});
vi.mock("@/lib/channel-access", async () => (await import("./no-private-channels")).noPrivateChannels());
vi.mock("@/lib/prisma", async () => {
  const empty = { findMany: vi.fn(async () => []) };
  return {
    prisma: {
      ...(await import("./fake-account-records")).createAccountRecords().models,
      user: {
        findUnique: vi.fn(async () => ({ id: "u-me", email: "me@example.test", name: "Me", createdAt: new Date("2026-01-01T00:00:00Z"), termsVersion: null, termsAcceptedAt: null, avatarId: null, memberships: [], reactions: [], mentions: [], servers: [] })),
      },
      message: empty,
      directMessage: empty,
      attachment: empty,
      ban: empty,
      timeout: empty,
      auditEntry: empty,
      userBlock: empty,
      report: empty,
      securityEvent: {
        create: vi.fn(async ({ data }: { data: Omit<Row, "id" | "createdAt"> }) => void log.rows.push({ id: `e${log.rows.length}`, createdAt: new Date(), ...data })),
        findMany: vi.fn(async ({ where }: { where: { userId: string; createdAt: { gte: Date } } }) =>
          log.rows
            .filter((row) => row.userId === where.userId && row.createdAt >= where.createdAt.gte)
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())),
      },
    },
  };
});

import { GET as EXPORT } from "@/app/api/user/export/route";

const exportIt = async () => {
  const res = await EXPORT(new NextRequest("http://localhost/api/user/export"));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  log.rows.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GET /api/user/export", () => {
  it("carries the person's own security log, all of the 12 months, newest first, without an id or a hash", async () => {
    log.rows.push(
      { id: "1", userId: "u-me", kind: "SIGN_IN_NEW_BROWSER", detail: "Firefox on Linux", browserHash: "secret-hash", createdAt: new Date("2026-06-01T10:00:00Z") },
      { id: "2", userId: "u-me", kind: "PASSKEY_ADDED", detail: null, browserHash: null, createdAt: new Date("2026-09-01T10:00:00Z") },
      { id: "3", userId: "u-else", kind: "PASSKEY_REMOVED", detail: null, browserHash: null, createdAt: new Date("2026-10-01T10:00:00Z") },
      { id: "4", userId: "u-me", kind: "SESSION_ENDED", detail: null, browserHash: null, createdAt: new Date("2024-01-01T00:00:00Z") },
    );
    const { status, body } = await exportIt();
    expect(status).toBe(200);
    const kinds = body.securityLog.map((event: { kind: string }) => event.kind);
    expect(kinds).toEqual(["STEP_UP_USED", "PASSKEY_ADDED", "SIGN_IN_NEW_BROWSER"]);
    expect(body.securityLog[2]).toEqual({ kind: "SIGN_IN_NEW_BROWSER", detail: "Firefox on Linux", at: "2026-06-01T10:00:00.000Z" });
    expect(JSON.stringify(body)).not.toContain("secret-hash");
    expect(JSON.stringify(body.securityLog)).not.toContain("u-else");
  });

  it("records its own use as a step-up, once per export", async () => {
    await exportIt();
    await exportIt();
    const own = log.rows.filter((row) => row.kind === "STEP_UP_USED");
    expect(own).toHaveLength(2);
    expect(own[0]).toMatchObject({ userId: "u-me", detail: "export" });
  });

  it("has an empty log for a person nothing has happened to, besides the export itself", async () => {
    const { body } = await exportIt();
    expect(body.securityLog.map((event: { kind: string }) => event.kind)).toEqual(["STEP_UP_USED"]);
  });
});

describe("Settings: the security log", () => {
  const show = (lang: Lang, events: Array<{ kind: string; detail: string | null; at: string }>) =>
    renderToStaticMarkup(
      <I18nProvider lang={lang}>
        <SecurityLog events={events} />
      </I18nProvider>,
    );

  it.each(["en", "sv"] as const)("lists each event with its name, line and time in %s", (lang) => {
    const s = dictionary[lang].settings;
    const html = show(lang, [
      { kind: "SIGN_IN_NEW_BROWSER", detail: "Firefox on Linux", at: "2026-12-14T10:00:00.000Z" },
      { kind: "STEP_UP_USED", detail: "export", at: "2026-12-13T10:00:00.000Z" },
      { kind: "SECOND_FACTOR_REMOVED", detail: null, at: "2026-12-12T10:00:00.000Z" },
    ]);
    expect(html).toContain(s.securityLead);
    expect(html).toContain(s.securityKinds.SIGN_IN_NEW_BROWSER);
    expect(html).toContain("Firefox on Linux");
    expect(html).toContain(s.securityKinds.STEP_UP_USED);
    expect(html).toContain(s.securityPurposes.export);
    expect(html).toContain(s.securityKinds.SECOND_FACTOR_REMOVED);
    expect(html.indexOf(s.securityKinds.SIGN_IN_NEW_BROWSER)).toBeLessThan(html.indexOf(s.securityKinds.SECOND_FACTOR_REMOVED));
    expect(html).not.toContain(s.securityEmpty);
  });

  it.each(["en", "sv"] as const)("says nothing has been recorded when the log is empty, in %s", (lang) => {
    expect(show(lang, [])).toContain(dictionary[lang].settings.securityEmpty);
  });

  it("names a kind it does not know by its code rather than hiding it", () => {
    expect(show("en", [{ kind: "E2EE_KEY_ROTATED", detail: null, at: "2026-12-14T10:00:00.000Z" }])).toContain("E2EE_KEY_ROTATED");
  });
});
