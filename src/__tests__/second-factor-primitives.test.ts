// @vitest-environment node
// The parts of the second factor that have no database: the one-time password, the sealed secret, the backup codes and
// the QR code. The one-time password is checked against the test vectors of RFC 6238 (appendix B) and RFC 4226 (appendix D).
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base32Decode, base32Encode } from "@/lib/second-factor/base32";
import { hashBackupCode, looksLikeBackupCode, newBackupCodes, normalizeBackupCode } from "@/lib/second-factor/backup-codes";
import { MissingKeyError, open, seal } from "@/lib/second-factor/crypto";
import { QR_MAX_BYTES, qrMatrix, qrSvg } from "@/lib/second-factor/qr";
import { hotp, matchTotp, newTotpSecret, otpauthUrl, spacedSecret, stepAt } from "@/lib/second-factor/totp";

const KEY = Buffer.alloc(32, 7).toString("base64");
beforeEach(() => vi.stubEnv("TWO_FACTOR_KEY", KEY));
afterEach(() => vi.unstubAllEnvs());

describe("one-time passwords", () => {
  const rfcSecret = Buffer.from("12345678901234567890");

  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])("makes the code RFC 6238 gives for t=%i", (seconds, code) => {
    expect(hotp(rfcSecret, Math.floor(seconds / 30), 8)).toBe(code);
  });

  it.each([
    [0, "755224"],
    [1, "287082"],
    [2, "359152"],
    [9, "520489"],
  ])("makes the code RFC 4226 gives for counter %i", (counter, code) => {
    expect(hotp(rfcSecret, counter)).toBe(code);
  });

  const secret = base32Encode(rfcSecret);
  const at = 1111111109 * 1000;

  it("accepts the code of this step and of the steps either side, and nothing else", () => {
    const step = stepAt(at);
    for (const offset of [-1, 0, 1]) expect(matchTotp(secret, hotp(rfcSecret, step + offset), at, null)).toBe(step + offset);
    expect(matchTotp(secret, hotp(rfcSecret, step + 2), at, null)).toBeNull();
    expect(matchTotp(secret, hotp(rfcSecret, step - 2), at, null)).toBeNull();
  });

  it("refuses a code whose step was already used, so a code works once", () => {
    const step = stepAt(at);
    const code = hotp(rfcSecret, step);
    expect(matchTotp(secret, code, at, step - 1)).toBe(step);
    expect(matchTotp(secret, code, at, step)).toBeNull();
    // an earlier step than the last one used is refused as well
    expect(matchTotp(secret, hotp(rfcSecret, step - 1), at, step)).toBeNull();
  });

  it("refuses anything that is not six digits", () => {
    for (const bad of ["", "12345", "1234567", "abcdef", "12 456", "١٢٣٤٥٦"]) expect(matchTotp(secret, bad, at, null)).toBeNull();
  });

  it("makes a secret of 160 bits that an authenticator app reads, and puts no email in the address", () => {
    const made = newTotpSecret();
    expect(made).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(made)).toHaveLength(20);
    expect(newTotpSecret()).not.toBe(made);
    const url = otpauthUrl(made, "Anna Berg");
    expect(url).toBe(`otpauth://totp/TheCord%3AAnna%20Berg?secret=${made}&issuer=TheCord`);
    expect(url).not.toContain("@");
    expect(spacedSecret("ABCDEFGHIJKL")).toBe("ABCD EFGH IJKL");
  });

  it("round-trips base32", () => {
    for (const bytes of [Buffer.alloc(0), Buffer.from([0]), Buffer.from("foobar"), Buffer.from(Array.from({ length: 37 }, (_, i) => i * 7))]) {
      expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
    }
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(() => base32Decode("not base32!")).toThrow();
  });
});

describe("the sealed secret", () => {
  it("opens to what was sealed, and is not the secret on the page", () => {
    const sealed = seal("JBSWY3DPEHPK3PXP", "user-1");
    expect(sealed).not.toContain("JBSWY3DPEHPK3PXP");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(open(sealed, "user-1")).toBe("JBSWY3DPEHPK3PXP");
  });

  it("seals the same text differently each time", () => {
    expect(seal("same", "u")).not.toBe(seal("same", "u"));
  });

  it("does not open for another person's row, with a changed byte, or under another key", () => {
    const sealed = seal("JBSWY3DPEHPK3PXP", "user-1");
    expect(() => open(sealed, "user-2")).toThrow();
    const parts = sealed.split(".");
    parts[3] = Buffer.from(Buffer.from(parts[3], "base64url").map((b, i) => (i === 0 ? b ^ 1 : b))).toString("base64url");
    expect(() => open(parts.join("."), "user-1")).toThrow();
    vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 8).toString("base64"));
    expect(() => open(sealed, "user-1")).toThrow();
  });

  it("refuses to run without an application key, or with a short one", () => {
    vi.stubEnv("TWO_FACTOR_KEY", "");
    expect(() => seal("x", "u")).toThrow(MissingKeyError);
    vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(16).toString("base64"));
    expect(() => seal("x", "u")).toThrow(MissingKeyError);
  });
});

describe("backup codes", () => {
  it("are ten, different, and written xxxxx-xxxxx with no look-alike characters", () => {
    const codes = newBackupCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[abcdefghjkmnpqrstuvwxyz2-9]{5}-[abcdefghjkmnpqrstuvwxyz2-9]{5}$/);
  });

  it("are read without regard to case, dash or spaces", () => {
    expect(normalizeBackupCode(" ABCDE-fghjk ")).toBe("abcdefghjk");
    expect(hashBackupCode("u", "ABCDE-fghjk")).toBe(hashBackupCode("u", "abcdefghjk"));
    expect(looksLikeBackupCode("abcde-fghjk")).toBe(true);
    expect(looksLikeBackupCode("123456")).toBe(false);
  });

  it("are stored as a keyed hash that differs per person and says nothing of the code", () => {
    const hash = hashBackupCode("u1", "abcde-fghjk");
    expect(hash).not.toContain("abcde");
    expect(hashBackupCode("u2", "abcde-fghjk")).not.toBe(hash);
    vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 9).toString("base64"));
    expect(hashBackupCode("u1", "abcde-fghjk")).not.toBe(hash);
  });
});

// Digests of the matrices an independent encoder (the QRCode.js port inside qrcode-terminal) makes for the same text, version,
// level M and mask: the module for module comparison was run once, when the encoder was written, and these pin it.
const digest = (m: boolean[][]) => createHash("sha256").update(m.map((row) => row.map((d) => (d ? "1" : "0")).join("")).join("")).digest("hex").slice(0, 16);

describe("the QR code", () => {
  const url = "otpauth://totp/TheCord%3AAnna?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=TheCord";

  it.each([
    [url, 0, 5, "c18b3cea2a644a5d"],
    [url, 3, 5, "e509d3012aaae4c5"],
    [url, 5, 5, "184cedf7d84600db"],
    ["z".repeat(130), 0, 8, "cfba3d84ac0f19d3"],
    ["z".repeat(130), 7, 8, "d168485314a32ea0"],
    ["v".repeat(190), 2, 10, "39977594094ba58c"],
  ])("matches the independent encoder (%#, mask %i, version %i)", (text, mask, version, expected) => {
    const matrix = qrMatrix(text, mask);
    expect(matrix.length).toBe(17 + 4 * version);
    expect(digest(matrix)).toBe(expected);
  });

  it("picks one of the eight masks when none is forced", () => {
    const chosen = digest(qrMatrix(url));
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((mask) => digest(qrMatrix(url, mask)))).toContain(chosen);
  });

  it("has the three finder patterns and the timing lines", () => {
    const m = qrMatrix(url);
    const n = m.length;
    for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
      expect(m[r][c] && m[r][c + 6] && m[r + 6][c] && m[r + 6][c + 6] && m[r + 3][c + 3]).toBe(true);
      expect(m[r + 1][c + 1] || m[r + 1][c + 5] || m[r + 5][c + 1]).toBe(false);
    }
    for (let i = 8; i < n - 8; i++) expect(m[6][i]).toBe(i % 2 === 0);
  });

  it("is an SVG of a path only, so a page can hold it", () => {
    const svg = qrSvg(url);
    expect(svg).toMatch(/^<svg [^>]*viewBox="0 0 \d+ \d+"/);
    expect(svg).not.toMatch(/<script|onload|href/i);
    expect((svg.match(/<(\w+)/g) ?? []).sort()).toEqual(["<path", "<rect", "<svg"]);
  });

  it("holds an otpauth address with a long name and refuses more than it can", () => {
    expect(() => qrMatrix(`otpauth://totp/TheCord%3A${"x".repeat(30)}?secret=${"A".repeat(32)}&issuer=TheCord`)).not.toThrow();
    expect(() => qrMatrix("x".repeat(QR_MAX_BYTES))).not.toThrow();
    expect(() => qrMatrix("x".repeat(QR_MAX_BYTES + 1))).toThrow(/Too long/);
  });
});
