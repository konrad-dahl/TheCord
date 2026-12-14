import { describe, expect, it } from "vitest";
import {
  attachmentUrl,
  cleanFileName,
  contentDisposition,
  formatBytes,
  isAttachmentId,
  isImageAttachment,
  MAX_FILE_BYTES,
  MAX_FILES_PER_MESSAGE,
  MAX_NAME_LENGTH,
  splitName,
  toAttachmentWire,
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

describe("cleanFileName", () => {
  it("keeps an ordinary name, accents and spaces included", () => {
    expect(cleanFileName("Semesterbilder våren 2026.png")).toBe("Semesterbilder våren 2026.png");
  });

  it("cuts a directory part, whichever way it is written", () => {
    expect(cleanFileName("../../etc/passwd")).toBe("passwd");
    expect(cleanFileName("C:\\Users\\anna\\rapport.pdf")).toBe("rapport.pdf");
    expect(cleanFileName("/var/www/index.html")).toBe("index.html");
  });

  it("replaces control characters, direction marks and the characters a file system refuses", () => {
    expect(cleanFileName("a\u0000b\u001fc.txt")).toBe("a_b_c.txt");
    // The right-to-left override that makes "gpj.exe" read as "exe.jpg"
    expect(cleanFileName("fotoa\u202Egpj.exe")).not.toMatch(/\u202e/);
    expect(cleanFileName('a<b>c:d"e|f?g*h.txt')).toBe("a_b_c_d_e_f_g_h.txt");
    expect(cleanFileName("zero\u200bwidth\ufeff.txt")).toBe("zero_width_.txt");
  });

  it("leaves no hidden file, no trailing dot or space, and never an empty name", () => {
    expect(cleanFileName(".htaccess")).toBe("htaccess");
    expect(cleanFileName("...")).toBe("file");
    expect(cleanFileName("")).toBe("file");
    expect(cleanFileName("   ")).toBe("file");
    expect(cleanFileName("////")).toBe("file");
    expect(cleanFileName("report. ")).toBe("report");
    expect(cleanFileName("\u0000\u0001")).toBe("file");
  });

  it("shortens a long name in the middle and keeps its extension", () => {
    const name = cleanFileName(`${"a".repeat(400)}.pdf`);
    expect(name.length).toBeLessThanOrEqual(MAX_NAME_LENGTH);
    expect(name.endsWith(".pdf")).toBe(true);
    expect(cleanFileName("b".repeat(400)).length).toBeLessThanOrEqual(MAX_NAME_LENGTH);
  });

  it("is the same cleaned once or twice", () => {
    for (const raw of ["../x/ä ö.png", "a\u202eb.exe", " .. ", "x".repeat(300) + ".tar.gz"]) {
      expect(cleanFileName(cleanFileName(raw))).toBe(cleanFileName(raw));
    }
  });
});

describe("contentDisposition", () => {
  it("names the disposition and carries the name twice: plain ASCII and UTF-8", () => {
    expect(contentDisposition("attachment", "rapport.pdf")).toBe(`attachment; filename="rapport.pdf"; filename*=UTF-8''rapport.pdf`);
    const inline = contentDisposition("inline", "blå häst.png");
    expect(inline.startsWith("inline; ")).toBe(true);
    expect(inline).toContain('filename="bl_ h_st.png"');
    expect(inline).toContain("filename*=UTF-8''bl%C3%A5%20h%C3%A4st.png");
  });

  it("cannot be ended early by a quote, a line break or a percent sign in the name", () => {
    const header = contentDisposition("attachment", 'a"; filename="evil.exe\r\nSet-Cookie: x=1.txt');
    expect(header).not.toMatch(/[\r\n]/);
    // Exactly one quoted filename parameter, and its value holds no quote
    expect(header.match(/filename="/g)).toHaveLength(1);
    expect(header.match(/filename="([^"]*)"/)).not.toBeNull();
    expect(contentDisposition("attachment", "100%.txt")).toContain('filename="100_.txt"');
  });

  it("encodes the characters encodeURIComponent leaves", () => {
    expect(contentDisposition("attachment", "it's (1).txt")).toContain("filename*=UTF-8''it%27s%20%281%29.txt");
  });

  it("cleans the name again, so a row with a path in it sends only the name", () => {
    expect(contentDisposition("attachment", "../../secret.txt")).toBe(`attachment; filename="secret.txt"; filename*=UTF-8''secret.txt`);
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
  it("makes the address of a file, and the one for a download", () => {
    expect(attachmentUrl("abc")).toBe("/api/attachments/abc");
    expect(attachmentUrl("abc", true)).toBe("/api/attachments/abc?download=1");
  });

  it("shows only png, jpeg, gif and webp as pictures", () => {
    expect(isImageAttachment({ type: "image/png" })).toBe(true);
    expect(isImageAttachment({ type: "image/svg+xml" })).toBe(false);
    expect(isImageAttachment({ type: "text/html" })).toBe(false);
  });

  it("sends a row to a browser as four fields and no more", () => {
    const wire = toAttachmentWire({ id: "id", fileName: "../a.png", contentType: "image/png", size: 5, ...({ uploaderId: "u1", channelId: "c1" } as object) });
    expect(wire).toEqual({ id: "id", name: "a.png", type: "image/png", size: 5 });
  });
});
