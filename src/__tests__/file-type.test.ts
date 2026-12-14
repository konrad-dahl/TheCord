import { describe, expect, it } from "vitest";
import { INLINE_IMAGE_TYPES, isInlineImage, sniffType, UNKNOWN_TYPE } from "@/lib/file-type";

const bytes = (...values: number[]) => Uint8Array.from(values);
const text = (value: string) => new TextEncoder().encode(value);
const withTail = (head: Uint8Array, length = 64) => {
  const out = new Uint8Array(length);
  out.set(head);
  return out;
};

describe("sniffType: images", () => {
  it("knows a PNG, a JPEG, a GIF and a WebP by their first bytes", () => {
    expect(sniffType(withTail(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)))).toBe("image/png");
    expect(sniffType(withTail(bytes(0xff, 0xd8, 0xff, 0xe0)))).toBe("image/jpeg");
    expect(sniffType(withTail(text("GIF89a")))).toBe("image/gif");
    expect(sniffType(withTail(text("GIF87a")))).toBe("image/gif");
    expect(sniffType(withTail(Uint8Array.from([...text("RIFF"), 1, 2, 3, 4, ...text("WEBPVP8 ")])))).toBe("image/webp");
  });

  it("does not take a WAV for a WebP: both are RIFF", () => {
    expect(sniffType(withTail(Uint8Array.from([...text("RIFF"), 1, 2, 3, 4, ...text("WAVEfmt ")])))).toBe("audio/wav");
  });

  it("shows inline only the four image types", () => {
    expect([...INLINE_IMAGE_TYPES].sort()).toEqual(["image/gif", "image/jpeg", "image/png", "image/webp"]);
    for (const type of INLINE_IMAGE_TYPES) expect(isInlineImage(type)).toBe(true);
    for (const type of ["image/svg+xml", "text/html", "application/pdf", "image/bmp", "image/x-icon", UNKNOWN_TYPE, ""]) {
      expect(isInlineImage(type)).toBe(false);
    }
  });
});

describe("sniffType: the bytes decide, not a name or a claimed type", () => {
  it("calls a script that is named like a picture what it is", () => {
    // The function is given bytes only; there is no name or content type for a client to lie with
    expect(sniffType(text("<script>fetch('/api/user/export')</script>"))).toBe("text/html");
    expect(isInlineImage(sniffType(text("<script>alert(1)</script>")))).toBe(false);
  });

  it("calls an SVG an SVG, with or without a prolog, a byte order mark or leading white space", () => {
    expect(sniffType(text('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'))).toBe("image/svg+xml");
    expect(sniffType(text('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe("image/svg+xml");
    expect(sniffType(text('\n  \t<SVG xmlns="http://www.w3.org/2000/svg"/>'))).toBe("image/svg+xml");
    expect(sniffType(Uint8Array.from([0xef, 0xbb, 0xbf, ...text("<svg/>")]))).toBe("image/svg+xml");
  });

  it("calls HTML HTML, however it starts", () => {
    expect(sniffType(text("<!DOCTYPE html><html><body>hi</body></html>"))).toBe("text/html");
    expect(sniffType(text("  <html><script>1</script></html>"))).toBe("text/html");
    expect(sniffType(text("<iframe src=//example.test></iframe>"))).toBe("text/html");
    expect(sniffType(text("<p>hi</p><script>1</script>"))).toBe("text/html");
  });

  it("does not let an image header hide behind text: the signature must be the first bytes", () => {
    expect(sniffType(text("  \u0089PNG\r\n\u001a\n"))).not.toBe("image/png");
    expect(sniffType(Uint8Array.from([0x20, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).not.toBe("image/png");
  });

  it("keeps an HTML page that has a PNG's start somewhere inside it as HTML", () => {
    expect(sniffType(text("<html>\u0089PNG\r\n\u001a\n</html>"))).toBe("text/html");
  });

  it("says plain text for text, and application/xml for XML that is not an SVG", () => {
    expect(sniffType(text("Hello, världen!\nSecond line\n"))).toBe("text/plain");
    expect(sniffType(text('<?xml version="1.0"?><note/>'))).toBe("application/xml");
  });
});

describe("sniffType: other files", () => {
  it("knows documents, archives, audio and video", () => {
    expect(sniffType(text("%PDF-1.7\n"))).toBe("application/pdf");
    expect(sniffType(bytes(0x50, 0x4b, 0x03, 0x04, 0, 0))).toBe("application/zip");
    expect(sniffType(bytes(0x1f, 0x8b, 0x08, 0))).toBe("application/gzip");
    expect(sniffType(bytes(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c))).toBe("application/x-7z-compressed");
    expect(sniffType(Uint8Array.from([0, 0, 0, 0x18, ...text("ftypmp42")]))).toBe("video/mp4");
    expect(sniffType(Uint8Array.from([0, 0, 0, 0x14, ...text("ftypqt  ")]))).toBe("video/quicktime");
    expect(sniffType(Uint8Array.from([0, 0, 0, 0x14, ...text("ftypM4A ")]))).toBe("audio/mp4");
    expect(sniffType(bytes(0x1a, 0x45, 0xdf, 0xa3))).toBe("video/webm");
    expect(sniffType(text("ID3\u0004"))).toBe("audio/mpeg");
    expect(sniffType(text("OggS\u0000"))).toBe("audio/ogg");
    expect(sniffType(text("fLaC"))).toBe("audio/flac");
  });

  it("says application/octet-stream for bytes nothing recognises, and for nothing at all", () => {
    expect(sniffType(bytes(0x00, 0x01, 0x02, 0x03, 0x04, 0x05))).toBe(UNKNOWN_TYPE);
    expect(sniffType(bytes(0xc3, 0x28, 0xa0, 0xa1))).toBe(UNKNOWN_TYPE); // not valid UTF-8, not a signature
    expect(sniffType(new Uint8Array(0))).toBe(UNKNOWN_TYPE);
  });

  it("treats a short file as the signatures allow: a PNG signature cut short is not a PNG", () => {
    expect(sniffType(bytes(0x89, 0x50, 0x4e, 0x47))).toBe(UNKNOWN_TYPE);
    expect(sniffType(bytes(0xff, 0xd8))).toBe(UNKNOWN_TYPE);
  });

  it("reads text that is cut in the middle of a multi-byte character as text", () => {
    const whole = text("å".repeat(10));
    expect(sniffType(whole.subarray(0, whole.length - 1))).toBe("text/plain");
  });
});
