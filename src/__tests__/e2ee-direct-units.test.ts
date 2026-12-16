// @vitest-environment node
// The pieces of encrypted direct messages that need no engine: the chunked, padded file format and what it refuses, the message
// protocol and what a receiver does to a hostile body, the search index, and the rules of the timeline.
import { describe, expect, it } from "vitest";
import { bytes } from "./e2ee-browser-fakes";
import { decryptFile, encryptedSize, encryptFile, FILE_BUCKET_CHUNKS, FILE_CHUNK_BYTES, FILE_HEADER_BYTES, FileIntegrityError, FileTooLargeError, MAX_FILE_BYTES, bucketFor } from "@/lib/e2ee/files";
import * as server from "@/lib/e2ee-server/files";
import { cleanName, cleanText, decodeBody, encodeBody, openEnvelope, paddedLength, parseBody, ProtocolError, sealEnvelope, MAX_ENVELOPE_BYTES, PAD_STEPS } from "@/lib/e2ee/dm-protocol";
import { SearchIndex, tokenize } from "@/lib/e2ee/dm-search";
import { apply, newConversation, ordered, unread } from "@/lib/e2ee/dm-timeline";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("the file format", () => {
  it("is the one the server checks: same header, chunk, tag and buckets", () => {
    expect(FILE_HEADER_BYTES).toBe(server.FILE_HEADER_BYTES);
    expect(FILE_CHUNK_BYTES).toBe(server.FILE_CHUNK_BYTES);
    expect([...FILE_BUCKET_CHUNKS]).toEqual([...server.FILE_BUCKET_CHUNKS]);
    for (const c of FILE_BUCKET_CHUNKS) expect(encryptedSize(c)).toBe(server.encryptedFileSize(c));
    expect(bucketFor(MAX_FILE_BYTES)).toBeLessThanOrEqual(FILE_BUCKET_CHUNKS[FILE_BUCKET_CHUNKS.length - 1]);
  });

  it("pads to a bucket by at most a fifth above eight chunks, so the stored size says little", () => {
    for (let chunks = 9; chunks <= 400; chunks++) {
      const bucket = bucketFor(chunks * FILE_CHUNK_BYTES);
      expect(bucket).toBeGreaterThanOrEqual(chunks);
      expect(bucket / chunks).toBeLessThanOrEqual(1.25);
    }
    expect(bucketFor(0)).toBe(1);
    expect(bucketFor(1)).toBe(1);
    expect(bucketFor(FILE_CHUNK_BYTES + 1)).toBe(2);
  });

  it("round-trips files of every size around a chunk and holds no byte of the plain file", async () => {
    for (const size of [0, 1, 100, FILE_CHUNK_BYTES - 1, FILE_CHUNK_BYTES, FILE_CHUNK_BYTES + 1, 3 * FILE_CHUNK_BYTES + 17]) {
      const data = new Uint8Array(size).map((_, i) => (i * 7 + 3) % 256);
      const { ciphertext, key } = await encryptFile(data);
      expect(ciphertext.length).toBe(encryptedSize(bucketFor(size)));
      expect(await decryptFile(ciphertext, key, size)).toEqual(data);
    }
    const plain = bytes("a recognisable sentence that must not be on disk".repeat(10));
    const { ciphertext } = await encryptFile(plain);
    expect(Buffer.from(ciphertext).includes(Buffer.from("recognisable"))).toBe(false);
  });

  it("makes a new key and nonce for every file, so the same file never seals to the same bytes", async () => {
    const a = await encryptFile(bytes("same"));
    const b = await encryptFile(bytes("same"));
    expect(a.key).not.toEqual(b.key);
    expect(a.ciphertext).not.toEqual(b.ciphertext);
  });

  it("detects a flipped bit anywhere: the header, a chunk, a tag", async () => {
    const data = new Uint8Array(2 * FILE_CHUNK_BYTES + 5).fill(9);
    const { ciphertext, key } = await encryptFile(data);
    const chunk = FILE_CHUNK_BYTES + 16;
    for (const at of [0, 5, 12, FILE_HEADER_BYTES, FILE_HEADER_BYTES + 1000, FILE_HEADER_BYTES + chunk - 1, FILE_HEADER_BYTES + chunk + 7, ciphertext.length - 1]) {
      const bad = ciphertext.slice();
      bad[at] ^= 0x01;
      await expect(decryptFile(bad, key, data.length), `bit at ${at}`).rejects.toBeInstanceOf(FileIntegrityError);
    }
  });

  it("detects chunks swapped, dropped or repeated, a file cut short or lengthened, and a wrong key or size", async () => {
    const data = new Uint8Array(3 * FILE_CHUNK_BYTES).map((_, i) => i % 256);
    const { ciphertext, key } = await encryptFile(data);
    const c = FILE_CHUNK_BYTES + 16;
    const at = (i: number) => ciphertext.slice(FILE_HEADER_BYTES + i * c, FILE_HEADER_BYTES + (i + 1) * c);
    const header = ciphertext.slice(0, FILE_HEADER_BYTES);
    const join = (parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
    await expect(decryptFile(join([header, at(1), at(0), at(2)]), key, data.length)).rejects.toBeInstanceOf(FileIntegrityError);
    await expect(decryptFile(join([header, at(0), at(0), at(2)]), key, data.length)).rejects.toBeInstanceOf(FileIntegrityError);
    await expect(decryptFile(join([header, at(0), at(1)]), key, data.length)).rejects.toBeInstanceOf(FileIntegrityError);
    await expect(decryptFile(join([ciphertext, at(0)]), key, data.length)).rejects.toBeInstanceOf(FileIntegrityError);
    // The first three chunks of a four chunk file are a stored size the server would take, and still do not open: the third was
    // sealed as "not the last", which is what makes a cut at a chunk boundary show
    const longer = await encryptFile(new Uint8Array(4 * FILE_CHUNK_BYTES));
    const cut = join([longer.ciphertext.slice(0, FILE_HEADER_BYTES), ...[0, 1, 2].map((i) => longer.ciphertext.slice(FILE_HEADER_BYTES + i * c, FILE_HEADER_BYTES + (i + 1) * c))]);
    await expect(decryptFile(cut, longer.key, 3 * FILE_CHUNK_BYTES)).rejects.toBeInstanceOf(FileIntegrityError);
    await expect(decryptFile(ciphertext, new Uint8Array(32), data.length)).rejects.toBeInstanceOf(FileIntegrityError);
    await expect(decryptFile(ciphertext, key.slice(0, 31), data.length)).rejects.toBeInstanceOf(FileIntegrityError);
    await expect(decryptFile(ciphertext, key, data.length + 1)).rejects.toBeInstanceOf(FileIntegrityError);
    await expect(decryptFile(ciphertext, key, 10)).rejects.toBeInstanceOf(FileIntegrityError);
    await expect(decryptFile(new Uint8Array(1000), key, 10)).rejects.toBeInstanceOf(FileIntegrityError);
  });

  it("refuses a file over the limit", async () => {
    await expect(encryptFile(new Uint8Array(MAX_FILE_BYTES + 1))).rejects.toBeInstanceOf(FileTooLargeError);
  });
});

describe("the message protocol", () => {
  const msg = { k: "msg", id: ID(1), ts: 1_700_000_000_000, text: "hello" };

  it("takes a well-formed body and rebuilds it field by field, dropping what it does not know", () => {
    expect(parseBody({ ...msg, extra: "x", admin: true })).toEqual(msg);
    expect(parseBody({ k: "edit", id: ID(1), ts: 5, text: "e", more: 1 })).toEqual({ k: "edit", id: ID(1), ts: 5, text: "e" });
    expect(parseBody({ k: "del", id: ID(2), ts: 5 })).toEqual({ k: "del", id: ID(2), ts: 5 });
    expect(parseBody({ k: "react", id: ID(2), ts: 5, emoji: "👍", on: true })).toEqual({ k: "react", id: ID(2), ts: 5, emoji: "👍", on: true });
    expect(parseBody({ k: "read", conv: ID(3), seq: 4, ts: 5 })).toEqual({ k: "read", conv: ID(3), seq: 4, ts: 5 });
  });

  it("cleans the text the way the plaintext conversations do and refuses what is too long or empty", () => {
    expect(cleanText("a" + String.fromCharCode(0x202e) + "b" + String.fromCharCode(7) + "c\r\nd  ")).toBe("abc\nd");
    expect(cleanText("   ")).toBe("");
    expect((parseBody({ ...msg, text: "x\u0000y" }) as { text: string }).text).toBe("xy");
    expect(() => parseBody({ ...msg, text: "x".repeat(2001) })).toThrow(ProtocolError);
    expect(() => parseBody({ ...msg, text: "" })).toThrow(ProtocolError);
    expect(() => parseBody({ k: "edit", id: ID(1), ts: 1, text: "" })).toThrow(ProtocolError);
  });

  it("refuses ids, times, kinds, emoji and files that are out of range", () => {
    for (const bad of [
      { ...msg, id: "not-an-id" },
      { ...msg, ts: -1 },
      { ...msg, ts: 1.5 },
      { ...msg, ts: "now" },
      { k: "wipe" },
      null,
      [],
      "text",
      { k: "react", id: ID(1), ts: 1, emoji: "", on: true },
      { k: "react", id: ID(1), ts: 1, emoji: "abc", on: true },
      { k: "react", id: ID(1), ts: 1, emoji: "<b>", on: true },
      { k: "react", id: ID(1), ts: 1, emoji: "😀".repeat(17), on: true },
      { k: "read", conv: ID(1), seq: -1, ts: 1 },
      { ...msg, files: new Array(6).fill({ id: ID(9), name: "a", type: "a/b", size: 1, key: "A".repeat(43) }) },
      { ...msg, files: [{ id: ID(9), name: "a", type: "a/b", size: 1, key: "short" }] },
      { ...msg, files: [{ id: ID(9), name: "a", type: "a/b", size: MAX_FILE_BYTES + 1, key: "A".repeat(43) }] },
      { ...msg, reply: "x" },
    ]) {
      expect(() => parseBody(bad), JSON.stringify(bad)).toThrow(ProtocolError);
    }
  });

  it("cleans file names and types and keeps a message that is only files", () => {
    expect(cleanName("../../etc/passwd")).toBe("passwd");
    expect(cleanName("C:\\Users\\a\\b.txt")).toBe("b.txt");
    expect(cleanName("   ")).toBe("file");
    expect(cleanName(".hidden")).toBe("hidden");
    expect(cleanName("a".repeat(400) + ".png").length).toBeLessThanOrEqual(150);
    const only = parseBody({ k: "msg", id: ID(1), ts: 1, text: "", files: [{ id: ID(9), name: "x/y.png", type: "image/<png>", size: 3, key: "A".repeat(43) }] }) as { files: { name: string; type: string }[] };
    expect(only.files[0]).toMatchObject({ name: "y.png", type: "application/octet-stream" });
  });

  it("frames the envelope, pads it to a step and refuses what is not one", () => {
    const body = encodeBody({ k: "msg", id: ID(1), ts: 1, text: "hi" });
    const sig = new Uint8Array(64).fill(1);
    const sealed = sealEnvelope("u-alice", body, sig);
    expect(PAD_STEPS).toContain(sealed.length);
    const opened = openEnvelope(sealed);
    expect(opened.userId).toBe("u-alice");
    expect(opened.body).toEqual(body);
    expect(opened.signature).toEqual(sig);
    expect(decodeBody(opened.body)).toMatchObject({ k: "msg", text: "hi" });
    // Two messages of different lengths in one step are the same size on the wire
    expect(sealEnvelope("u-alice", encodeBody({ k: "msg", id: ID(1), ts: 1, text: "a longer message than the first one" }), sig).length).toBe(sealed.length);
    expect(() => openEnvelope(bytes("garbage"))).toThrow(ProtocolError);
    expect(() => openEnvelope(new Uint8Array(MAX_ENVELOPE_BYTES + 1))).toThrow(ProtocolError);
    expect(() => decodeBody(bytes("{nope"))).toThrow(ProtocolError);
    expect(() => paddedLength(MAX_ENVELOPE_BYTES + 1)).toThrow(ProtocolError);
    expect(() => sealEnvelope("u", new Uint8Array(MAX_ENVELOPE_BYTES), sig)).toThrow(ProtocolError);
  });
});

describe("search", () => {
  it("splits on anything but letters and digits and strips accents and case", () => {
    expect(tokenize("Åre, Ångström; naïve-café 2025!")).toEqual(["are", "angstrom", "naive", "cafe", "2025"]);
    expect(tokenize("   ")).toEqual([]);
  });

  it("finds every word, the last as a prefix, and forgets what is removed", () => {
    const index = new SearchIndex();
    index.add("m1", "Bring the umbrella tomorrow");
    index.add("m2", "Umbrellas are in the hall");
    index.add("m3", "tomorrow is fine");
    expect(index.search("umbrella").sort()).toEqual(["m1", "m2"]);
    expect(index.search("umbrella tomorrow")).toEqual(["m1"]);
    expect(index.search("tomor").sort()).toEqual(["m1", "m3"]);
    expect(index.search("the tomorrow")).toEqual(["m1"]);
    expect(index.search("")).toEqual([]);
    expect(index.search("zebra")).toEqual([]);
    index.remove("m1", "Bring the umbrella tomorrow");
    expect(index.search("umbrella")).toEqual(["m2"]);
    expect(SearchIndex.from(JSON.parse(JSON.stringify(index.toJSON()))).search("tomorrow")).toEqual(["m3"]);
  });
});

describe("the timeline", () => {
  const state = () => newConversation("c", "g", ["alice", "bob"]);
  const m = (id: number, text = "hi") => ({ k: "msg" as const, id: ID(id), ts: id, text });

  it("takes a message once, orders by number, and ignores a sender who is not one of the two", () => {
    const s = state();
    const index = new SearchIndex();
    expect(apply(s, "alice", 2, m(2, "second"), index)).toBe("message");
    expect(apply(s, "alice", 1, m(1, "first"), index)).toBe("message");
    expect(apply(s, "alice", 3, m(1, "again"), index)).toBe("ignored");
    expect(apply(s, "carol", 4, m(4), index)).toBe("ignored");
    expect(ordered(s).map((x) => x.text)).toEqual(["first", "second"]);
  });

  it("lets only the author edit or delete, and a deleted message cannot come back", () => {
    const s = state();
    const index = new SearchIndex();
    apply(s, "alice", 1, m(1, "mine"), index);
    expect(apply(s, "bob", 2, { k: "edit", id: ID(1), ts: 2, text: "bob's" }, index)).toBe("ignored");
    expect(apply(s, "bob", 3, { k: "del", id: ID(1), ts: 3 }, index)).toBe("ignored");
    expect(apply(s, "alice", 4, { k: "edit", id: ID(1), ts: 4, text: "edited" }, index)).toBe("edit");
    expect(s.messages[ID(1)]).toMatchObject({ text: "edited", editedAt: 4 });
    expect(index.search("edited")).toEqual([ID(1)]);
    expect(index.search("mine")).toEqual([]);
    expect(apply(s, "alice", 5, { k: "del", id: ID(1), ts: 5 }, index)).toBe("delete");
    expect(apply(s, "alice", 6, m(1, "back"), index)).toBe("ignored");
    expect(apply(s, "alice", 7, { k: "edit", id: ID(1), ts: 7, text: "x" }, index)).toBe("ignored");
    expect(Object.keys(s.messages)).toEqual([]);
  });

  it("toggles a reaction per person and ignores one for a message it does not hold", () => {
    const s = state();
    const index = new SearchIndex();
    apply(s, "alice", 1, m(1), index);
    expect(apply(s, "bob", 2, { k: "react", id: ID(1), ts: 2, emoji: "👍", on: true }, index)).toBe("reaction");
    expect(apply(s, "bob", 3, { k: "react", id: ID(1), ts: 3, emoji: "👍", on: true }, index)).toBe("ignored");
    expect(apply(s, "alice", 4, { k: "react", id: ID(1), ts: 4, emoji: "👍", on: true }, index)).toBe("reaction");
    expect(s.messages[ID(1)].reactions).toEqual({ "👍": ["bob", "alice"] });
    expect(apply(s, "bob", 5, { k: "react", id: ID(1), ts: 5, emoji: "👍", on: false }, index)).toBe("reaction");
    expect(apply(s, "alice", 6, { k: "react", id: ID(1), ts: 6, emoji: "👍", on: false }, index)).toBe("reaction");
    expect(s.messages[ID(1)].reactions).toEqual({});
    expect(apply(s, "bob", 7, { k: "react", id: ID(9), ts: 7, emoji: "👍", on: true }, index)).toBe("ignored");
  });

  it("counts unread from the server's numbers and what was opened, and never counts one's own", () => {
    const s = state();
    s.lastSeq = 10;
    expect(unread(s, "alice", 0)).toEqual({ exact: 0, pending: 10, total: 10 });
    const index = new SearchIndex();
    apply(s, "bob", 7, m(7), index);
    apply(s, "bob", 8, m(8), index);
    apply(s, "alice", 9, m(9), index);
    s.applied = 9;
    expect(unread(s, "alice", 0)).toEqual({ exact: 2, pending: 1, total: 3 });
    expect(unread(s, "alice", 7)).toEqual({ exact: 1, pending: 1, total: 2 });
    expect(unread(s, "alice", 10)).toEqual({ exact: 0, pending: 0, total: 0 });
    expect(unread(s, "bob", 0).exact).toBe(1);
  });
});

describe("the alert", () => {
  it("is the same two lines whoever wrote and whatever was said, in both languages, and names no one", async () => {
    const { contentFreeNotice } = await import("@/lib/e2ee/notice");
    const event = { type: "e2ee.message", groupId: "g1", seq: 7, sender: "Anna", text: "meet at nine" } as const;
    const en = contentFreeNotice(event);
    expect(en).toEqual({ title: "TheCord", body: "You have a new message", tag: "e2ee:g1" });
    expect(contentFreeNotice(event, "sv").body).toBe("Du har ett nytt meddelande");
    expect(JSON.stringify(en)).not.toMatch(/Anna|nine/);
    expect(contentFreeNotice({ groupId: "g1" })).toEqual(en);
  });
});

describe("what the page may ask of the worker", () => {
  it("is the listed direct-message methods only: the private ones of the service are refused by name", async () => {
    const { DM_METHODS } = await import("@/lib/e2ee/rpc");
    const { DirectMessages } = await import("@/lib/e2ee/dm");
    const { createHandler } = await import("@/lib/e2ee/handler");
    for (const name of DM_METHODS) expect(typeof (DirectMessages.prototype as unknown as Record<string, unknown>)[name], name).toBe("function");
    const handle = createHandler(async () => ({ dm: { send: async () => "sent", post: async () => "private", local: async () => "private" } }) as never);
    await handle({ id: 1, method: "start", args: [{ enabled: true, profile: "p" }] });
    expect(await handle({ id: 2, method: "dm.send", args: [] })).toMatchObject({ ok: true, value: "sent" });
    // The listed names reach the service; the service's other members never do
    for (const hidden of ["dm.post", "dm.local", "dm.view", "dm.updateLocal", "dm.constructor", "dm.__proto__"]) {
      expect(await handle({ id: 3, method: hidden as never, args: [] }), hidden).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Unknown method/) } });
    }
  });
});
