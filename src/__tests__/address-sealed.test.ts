// @vitest-environment node
// What the database holds of an address, and the job that seals the rows that hold one as it is or under the key before.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const table = vi.hoisted(() => ({ rows: [] as Array<{ id: string; sealedEmail: string; emailHash: string | null }> }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findMany: async () => table.rows.map((row) => ({ ...row })),
      updateMany: async ({ where, data }: { where: { id: string; sealedEmail: string }; data: object }) => {
        const hit = table.rows.find((row) => row.id === where.id && row.sealedEmail === where.sealedEmail);
        if (hit) Object.assign(hit, data);
        return { count: hit ? 1 : 0 };
      },
    },
  },
}));

import { emailOf, holdsEmail, isSealed, sealedColumns } from "@/lib/address";
import { sealAddresses } from "@/lib/address-sealing";

const key = (n: number) => Buffer.alloc(32, n).toString("base64");
const hashes = (email: string) => (holdsEmail(email).OR[0] as { emailHash: { in: string[] } }).emailHash.in;

beforeEach(() => {
  table.rows.length = 0;
  vi.stubEnv("TWO_FACTOR_KEY", key(1));
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a sealed address", () => {
  it("shows neither the address nor that two rows share one, and opens for its own row only", () => {
    const [a, b] = [sealedColumns("a", "Anna@Example.test"), sealedColumns("b", "Anna@Example.test")];
    expect(JSON.stringify([a, b]).toLowerCase()).not.toMatch(/anna|example|@/);
    expect(a.sealedEmail).not.toBe(b.sealedEmail);
    expect(emailOf({ id: "a", ...a })).toBe("Anna@Example.test");
    expect(() => emailOf({ id: "b", ...a })).toThrow();
  });

  it("is found in any case of its letters, and by its own address only", () => {
    const { emailHash } = sealedColumns("a", "Anna@Example.test");
    expect(hashes(" anna@example.TEST")).toContain(emailHash);
    expect(hashes("anne@example.test")).not.toContain(emailHash);
  });

  it("opens and is found while the key before is still listed, and not after", () => {
    const old = { id: "a", ...sealedColumns("a", "a@example.test") };
    vi.stubEnv("TWO_FACTOR_KEY", key(2));
    vi.stubEnv("TWO_FACTOR_KEY_PREVIOUS", key(1));
    expect(emailOf(old)).toBe("a@example.test");
    expect(hashes("a@example.test")).toContain(old.emailHash);
    expect(isSealed(old)).toBe(false);
    vi.stubEnv("TWO_FACTOR_KEY_PREVIOUS", "");
    expect(() => emailOf(old)).toThrow();
  });
});

describe("sealing what is left", () => {
  it("seals plain rows and those under the key before, leaves the rest, and has nothing to do the second time", async () => {
    const before = sealedColumns("old", "old@example.test");
    vi.stubEnv("TWO_FACTOR_KEY", key(2));
    vi.stubEnv("TWO_FACTOR_KEY_PREVIOUS", key(1));
    const now = sealedColumns("now", "now@example.test");
    table.rows.push({ id: "plain", sealedEmail: "plain@example.test", emailHash: null }, { id: "old", ...before }, { id: "now", ...now });
    expect(await sealAddresses()).toBe(2);
    expect(table.rows.every(isSealed)).toBe(true);
    expect(table.rows.map(emailOf)).toEqual(["plain@example.test", "old@example.test", "now@example.test"]);
    expect(table.rows[2]).toMatchObject(now);
    expect(await sealAddresses()).toBe(0);
  });

  it("goes on past a row nobody can open, and logs its id and no value", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    table.rows.push({ id: "broken", sealedEmail: "v1.a.b.c.d", emailHash: "x" }, { id: "plain", sealedEmail: "p@example.test", emailHash: null });
    expect(await sealAddresses()).toBe(1);
    expect(said).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(said.mock.calls)).toContain("broken");
    expect(JSON.stringify(said.mock.calls)).not.toContain("v1.a");
  });

  it("writes no plain address without a key", async () => {
    vi.stubEnv("TWO_FACTOR_KEY", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    table.rows.push({ id: "plain", sealedEmail: "p@example.test", emailHash: null });
    expect(await sealAddresses()).toBe(0);
    expect(table.rows[0].sealedEmail).toBe("p@example.test");
    expect(() => sealedColumns("a", "a@example.test")).toThrow("TWO_FACTOR_KEY");
  });
});
