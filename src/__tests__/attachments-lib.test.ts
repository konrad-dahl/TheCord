import { describe, expect, it } from "vitest";
import {
  attachmentUrl,
  formatBytes,
  isAttachmentId,
  isImageAttachment,
  MAX_FILE_BYTES,
  MAX_FILES_PER_MESSAGE,
  splitName,
} from "@/lib/attachments";

describe("limits", () => {
  it("are 5 files of 25 MB", () => {
    expect(MAX_FILES_PER_MESSAGE).toBe(5);
    expect(MAX_FILE_BYTES).toBe(25 * 1024 * 1024);
  });
});

describe("isAttachmentId", () => {
  it("takes only a UUID, so no path is built from free text", () => {
    expect(isAttachmentId("0b6f2f0e-8c1d-4c55-9a53-1f5a1d2f7a10")).toBe(true);
    for (const bad of ["", "..", "../etc/passwd", "0b6f2f0e-8c1d-4c55-9a53-1f5a1d2f7a10/..", "0b6f2f0e8c1d4c559a531f5a1d2f7a10", "x".repeat(36), "0b6f2f0e-8c1d-4c55-9a53-1f5a1d2f7a1\n"]) {
      expect(isAttachmentId(bad)).toBe(false);
    }
  });
});

describe("formatBytes", () => {
  it("reads as a person does", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(812)).toBe("812 B");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(4400)).toBe("4.3 KB");
    expect(formatBytes(12 * 1024 * 1024)).toBe("12 MB");
    expect(formatBytes(MAX_FILE_BYTES)).toBe("25 MB");
    expect(formatBytes(3 * 1024 ** 3)).toBe("3 GB");
  });

  it("says nothing for a size that is not one", () => {
    expect(formatBytes(-1)).toBe("");
    expect(formatBytes(Number.NaN)).toBe("");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("");
  });
});

describe("splitName", () => {
  it("leaves a short name whole and splits a long one so the end always shows", () => {
    expect(splitName("kort.png")).toEqual({ start: "kort.png", end: "" });
    const split = splitName("semesterbilder-från-vårens-resa-2026.jpeg");
    expect(split.start + split.end).toBe("semesterbilder-från-vårens-resa-2026.jpeg");
    expect(split.end.endsWith(".jpeg")).toBe(true);
  });
});

describe("the shapes", () => {
  it("makes the address of a file's ciphertext", () => {
    expect(attachmentUrl("abc")).toBe("/api/attachments/abc");
  });

  it("shows only png, jpeg, gif and webp as pictures", () => {
    expect(isImageAttachment({ type: "image/png" })).toBe(true);
    expect(isImageAttachment({ type: "image/svg+xml" })).toBe(false);
    expect(isImageAttachment({ type: "text/html" })).toBe(false);
  });
});
