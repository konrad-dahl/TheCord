// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_FILE_BYTES } from "@/lib/attachments";
import { EmptyUploadError, openStored, removeStoredFiles, storedPath, storeUpload, UploadTooLargeError, uploadsDir } from "@/lib/uploads";
import nextConfig from "../../next.config";

const ID = "0b6f2f0e-8c1d-4c55-9a53-1f5a1d2f7a10";
const OTHER = "5d1c1c1e-2b8e-4d0c-8f55-0a1a2b3c4d5e";

let dir: string;
const saved = process.env.UPLOADS_DIR;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "thecord-test-"));
  process.env.UPLOADS_DIR = dir;
});

afterEach(async () => {
  if (saved === undefined) delete process.env.UPLOADS_DIR;
  else process.env.UPLOADS_DIR = saved;
  await rm(dir, { recursive: true, force: true });
});

/** A body of the given chunks, as a request body arrives. */
function bodyOf(chunks: Uint8Array[], onPull?: (pulled: number) => void): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i >= chunks.length) return controller.close();
      controller.enqueue(chunks[i++]);
      onPull?.(i);
    },
  });
}

const filled = (length: number, byte = 0x61) => new Uint8Array(length).fill(byte);

describe("where the files are", () => {
  it("is UPLOADS_DIR when it is set, and a folder in the temporary directory when it is not", () => {
    expect(uploadsDir()).toBe(dir);
    delete process.env.UPLOADS_DIR;
    expect(uploadsDir()).toBe(join(tmpdir(), "thecord-uploads"));
    process.env.UPLOADS_DIR = "  ";
    expect(uploadsDir()).toBe(join(tmpdir(), "thecord-uploads"));
  });

  it("says once in the log, in production, that a missing UPLOADS_DIR means files that are lost on a restart", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.UPLOADS_DIR;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const fresh = await import("@/lib/uploads");
      expect(fresh.uploadsDir()).toBe(join(tmpdir(), "thecord-uploads"));
      fresh.uploadsDir();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("UPLOADS_DIR");
      // With the variable set there is nothing to say
      process.env.UPLOADS_DIR = dir;
      expect(fresh.uploadsDir()).toBe(dir);
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("says nothing in development and in the tests", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    delete process.env.UPLOADS_DIR;
    uploadsDir();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("is a file named by the id and by nothing a person typed", () => {
    expect(storedPath(ID)).toBe(join(dir, ID));
  });

  it("builds no path from anything that is not an id", () => {
    for (const bad of ["../x", "..", "", `${ID}/../${OTHER}`, "a/b", `${ID}.png`]) {
      expect(() => storedPath(bad)).toThrow();
    }
  });
});

describe("storeUpload", () => {
  it("writes the bytes under the id and returns their size and their start", async () => {
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const stored = await storeUpload(bodyOf([bytes.subarray(0, 4), bytes.subarray(4)]), ID);

    expect(stored.size).toBe(11);
    expect([...stored.head]).toEqual([...bytes]);
    expect([...(await readFile(storedPath(ID)))]).toEqual([...bytes]);
    expect(await readdir(dir)).toEqual([ID]);
  });

  it("keeps only the first 4096 bytes for the type, whatever the size", async () => {
    const stored = await storeUpload(bodyOf([filled(3000), filled(3000), filled(3000)]), ID);
    expect(stored.size).toBe(9000);
    expect(stored.head.length).toBe(4096);
  });

  it("takes a file of exactly the limit", async () => {
    const chunk = filled(1024 * 1024);
    const stored = await storeUpload(bodyOf(Array.from({ length: 25 }, () => chunk)), ID);
    expect(stored.size).toBe(MAX_FILE_BYTES);
    expect((await stat(storedPath(ID))).size).toBe(MAX_FILE_BYTES);
  });

  it("refuses one byte more than the limit, and leaves no file of any kind", async () => {
    const chunk = filled(1024 * 1024);
    const chunks = [...Array.from({ length: 25 }, () => chunk), filled(1)];
    await expect(storeUpload(bodyOf(chunks), ID)).rejects.toBeInstanceOf(UploadTooLargeError);
    expect(await readdir(dir)).toEqual([]);
  });

  it("stops reading at the limit: the rest of a huge body is never taken", async () => {
    const chunk = filled(1024 * 1024);
    let pulled = 0;
    // A body that would go on for a terabyte if it were read to the end
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(chunk);
      },
    });
    await expect(storeUpload(endless, ID, 5 * 1024 * 1024)).rejects.toBeInstanceOf(UploadTooLargeError);
    // 5 chunks reach the limit, the 6th crosses it; the stream's own read-ahead may add a couple. Never the whole body.
    expect(pulled).toBeLessThan(20);
    expect(await readdir(dir)).toEqual([]);
  });

  it("does not cancel the body when the limit is passed, and a source still feeding it cannot make an exception", async () => {
    // The server feeds a chunked request body as the bytes come in and writes into it without asking; a cancelled stream
    // is closed, so that write throws where no route can catch it. The body is left alone instead.
    let cancelled = false;
    let controllerOf!: ReadableStreamDefaultController<Uint8Array>;
    const fed = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerOf = controller;
        controller.enqueue(filled(3000));
        controller.enqueue(filled(3000));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(storeUpload(fed, ID, 4000)).rejects.toBeInstanceOf(UploadTooLargeError);
    expect(cancelled).toBe(false);
    expect(() => controllerOf.enqueue(filled(10))).not.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  it("refuses an empty body and leaves nothing", async () => {
    await expect(storeUpload(bodyOf([]), ID)).rejects.toBeInstanceOf(EmptyUploadError);
    await expect(storeUpload(bodyOf([new Uint8Array(0)]), ID)).rejects.toBeInstanceOf(EmptyUploadError);
    expect(await readdir(dir)).toEqual([]);
  });

  it("leaves nothing behind when the upload breaks off", async () => {
    let sent = false;
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(filled(2000));
        } else {
          controller.error(new Error("connection reset"));
        }
      },
    });
    await expect(storeUpload(broken, ID)).rejects.toThrow("connection reset");
    expect(await readdir(dir)).toEqual([]);
  });

  it("shows no half-written file under the final name while the body is still arriving", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let step = 0;
    const slow = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (step === 0) {
          step = 1;
          controller.enqueue(filled(1000));
        } else if (step === 1) {
          step = 2;
          await gate;
          controller.enqueue(filled(1000));
        } else {
          controller.close();
        }
      },
    });
    const pending = storeUpload(slow, ID);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await openStored(ID)).toBeNull();
    release();
    expect((await pending).size).toBe(2000);
    expect(await openStored(ID)).not.toBeNull();
  });

  it("makes the folder when it is not there yet", async () => {
    process.env.UPLOADS_DIR = join(dir, "not", "yet");
    await storeUpload(bodyOf([filled(10)]), ID);
    expect((await stat(join(dir, "not", "yet", ID))).size).toBe(10);
  });
});

describe("openStored and removeStoredFiles", () => {
  it("reads back what was stored, and is null for a file that is not there", async () => {
    await writeFile(storedPath(ID), "hello");
    const stream = await openStored(ID);
    expect(await new Response(stream).text()).toBe("hello");
    expect(await openStored(OTHER)).toBeNull();
  });

  it("removes the files of the ids it is given, and none of the others", async () => {
    await writeFile(storedPath(ID), "a");
    await writeFile(storedPath(OTHER), "b");
    await removeStoredFiles([ID]);
    expect(await readdir(dir)).toEqual([OTHER]);
  });

  it("is quiet about a file that is already gone", async () => {
    await expect(removeStoredFiles([ID, OTHER])).resolves.toBeUndefined();
  });
});

describe("the request body the proxy copies", () => {
  it("is 1 MB, smaller than the biggest file: the upload routes are outside the proxy, so a file is never cut or copied (see body-limit.test.ts)", () => {
    const limit = nextConfig.experimental?.proxyClientMaxBodySize;
    expect(limit).toBeDefined();
    const bytes = typeof limit === "number" ? limit : Number.parseFloat(String(limit)) * (/mb$/i.test(String(limit)) ? 1024 * 1024 : 1);
    expect(bytes).toBe(1024 * 1024);
    expect(bytes).toBeLessThan(MAX_FILE_BYTES);
  });
});
