// @vitest-environment node
// Changing TWO_FACTOR_KEY with the old value kept in TWO_FACTOR_KEY_PREVIOUS: nobody is signed out, an authenticator keeps
// working and its secret moves to the new key when it is used, and backup codes made before still work.
import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base32Decode } from "@/lib/second-factor/base32";
import { readChatCookie, signChatSession } from "@/lib/chat-session";
import { MissingKeyError, open, seal, sealedWithCurrentKey } from "@/lib/second-factor/crypto";
import { readProof, signProof } from "@/lib/second-factor/proof";
import { beginTotp, checkCode, confirmTotp } from "@/lib/second-factor/store";
import { hotp, stepAt } from "@/lib/second-factor/totp";

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fake-second-factor-db")).fakeSecondFactorDb() }));
vi.mock("@/lib/second-factor/events", () => ({ recordFactorChange: async () => {} }));

import { prisma } from "@/lib/prisma";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = prisma as any;
const OLD = Buffer.alloc(32, 1).toString("base64");
const NEW = Buffer.alloc(32, 2).toString("base64");
const NOW = new Date("2026-12-29T12:00:00Z").getTime();

const useKeys = (current: string, previous = "") => {
  vi.stubEnv("TWO_FACTOR_KEY", current);
  vi.stubEnv("TWO_FACTOR_KEY_PREVIOUS", previous);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  useKeys(OLD);
  for (const table of ["twoFactor", "twoFactorBackupCode"]) db[table].rows = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** An authenticator set up under the key in use, with its backup codes. */
async function enrol() {
  const { secret } = (await beginTotp("u1"))!;
  const codes = (await confirmTotp("u1", new Date()))!;
  return { secret, codes };
}

const appCode = (secret: string) => hotp(base32Decode(secret), stepAt(Date.now()));

/** A secret as it was stored before the key id was written: four parts. */
function sealWithoutKeyId(plain: string, context: string, key: string) {
  const derived = Buffer.from(hkdfSync("sha256", Buffer.from(key, "base64"), Buffer.alloc(0), "thecord:2fa:totp-secret", 32));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derived, iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", ...[iv, cipher.getAuthTag(), body].map((part) => part.toString("base64url"))].join(".");
}

describe("a sealed secret across a change of key", () => {
  it("opens under the new key while the old one is listed, and not once it is gone", () => {
    const sealed = seal("JBSWY3DPEHPK3PXP", "u1");
    useKeys(NEW, OLD);
    expect(open(sealed, "u1")).toBe("JBSWY3DPEHPK3PXP");
    expect(sealedWithCurrentKey(sealed)).toBe(false);
    expect(() => open(sealed, "u2")).toThrow();
    useKeys(NEW);
    expect(() => open(sealed, "u1")).toThrow();
  });

  it("ends in the key id that docs/engineering.md says how to compute", () => {
    const id = Buffer.from(hkdfSync("sha256", Buffer.from(OLD, "base64"), Buffer.alloc(0), "thecord:2fa:key-id", 6)).toString("base64url");
    expect(seal("x", "u1").split(".")[4]).toBe(id);
  });

  it("opens one stored without a key id, under either key", () => {
    const stored = sealWithoutKeyId("JBSWY3DPEHPK3PXP", "u1", OLD);
    expect(open(stored, "u1")).toBe("JBSWY3DPEHPK3PXP");
    useKeys(NEW, OLD);
    expect(open(stored, "u1")).toBe("JBSWY3DPEHPK3PXP");
    expect(sealedWithCurrentKey(stored)).toBe(false);
  });

  it("is sealed again under the new key when its code is taken, and then needs the old one no more", async () => {
    const { secret } = await enrol();
    const before = db.twoFactor.rows[0].secret;
    useKeys(NEW, OLD);
    expect(await checkCode("u1", appCode(secret), new Date())).toEqual({ ok: true });
    const after = db.twoFactor.rows[0].secret;
    expect(after).not.toBe(before);
    expect(sealedWithCurrentKey(after)).toBe(true);
    useKeys(NEW);
    vi.setSystemTime(NOW + 60_000);
    expect(await checkCode("u1", appCode(secret), new Date())).toEqual({ ok: true });
  });

  it("is left alone by a wrong code, and by a right one when it is under the current key already", async () => {
    const { secret } = await enrol();
    const before = db.twoFactor.rows[0].secret;
    expect(await checkCode("u1", appCode(secret), new Date())).toEqual({ ok: true });
    expect(db.twoFactor.rows[0].secret).toBe(before);
    useKeys(NEW, OLD);
    const wrong = String((Number(appCode(secret)) + 1) % 1_000_000).padStart(6, "0");
    expect(await checkCode("u1", wrong, new Date())).toMatchObject({ ok: false });
    expect(db.twoFactor.rows[0].secret).toBe(before);
  });
});

describe("backup codes across a change of key", () => {
  it("still work, once each, while the old key is listed", async () => {
    const { codes } = await enrol();
    useKeys(NEW, OLD);
    expect(await checkCode("u1", codes[0], new Date())).toEqual({ ok: true });
    expect(await checkCode("u1", codes[0], new Date())).toMatchObject({ ok: false });
    useKeys(NEW);
    expect(await checkCode("u1", codes[1], new Date())).toMatchObject({ ok: false });
  });
});

describe("signed cookies across a change of key", () => {
  const proof = { userId: "u1", sessionId: "sess_1", verifiedAt: NOW, renewedAt: NOW };
  const identity = { clerkId: "user_1", sessionId: "sess_1" };
  const read = (cookie: string) => readProof(new Headers({ cookie: `thecord_2fa=${cookie}` }), "u1", "sess_1", NOW);
  const readChat = (cookie: string) => readChatCookie(new Headers({ cookie: `thecord_chat=${cookie}` }), NOW);

  it("accepts what either key signed, and signs with the new one", () => {
    const oldProof = signProof(proof);
    const oldChat = signChatSession(identity, NOW);
    useKeys(NEW, OLD);
    expect(read(oldProof)).toEqual(proof);
    expect(readChat(oldChat)).toEqual(identity);
    const newProof = signProof(proof);
    const newChat = signChatSession(identity, NOW);
    useKeys(NEW);
    expect(read(newProof)).toEqual(proof);
    expect(readChat(newChat)).toEqual(identity);
    expect(read(oldProof)).toBeNull();
    expect(readChat(oldChat)).toBeNull();
  });

  it("accepts nothing signed by a key that is not listed", () => {
    useKeys(Buffer.alloc(32, 3).toString("base64"));
    const forged = signProof(proof);
    useKeys(NEW, OLD);
    expect(read(forged)).toBeNull();
  });
});

describe("a previous key that cannot be used", () => {
  it("is a missing key, not something to carry on without", () => {
    const sealed = seal("x", "u1");
    useKeys(OLD, Buffer.alloc(16).toString("base64"));
    expect(() => open(sealed, "u1")).toThrow(MissingKeyError);
    expect(() => open(sealed, "u1")).toThrow("TWO_FACTOR_KEY_PREVIOUS");
  });
});
