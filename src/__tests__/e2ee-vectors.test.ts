// @vitest-environment node
// The RFC 9420 passive-client test vectors (mlswg/mls-implementations, test-vectors/), run on the wasm build of OpenMLS that
// the browser loads: the same crate with the same flags, built a second time with its `vectors` feature (wasm/build.sh). A passive
// client takes a key package, joins from the welcome, takes in every proposal and commit, and after each its epoch authenticator
// has to be the vector's. Only the vectors for ciphersuite 1 (0x0001) are kept in the repository.
// The app speaks the hybrid suite 0x004F, which has no published vectors: these check the protocol the two share, and not its key agreement.
//
// The vectors were made in 2024 and 2025 and their key packages have lifetimes that have run out; the clock the module reads
// (Date.now, through web-time) is set to a day inside each file's lifetimes while it runs, and put back.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WASM_DIR } from "./e2ee-browser-fakes";

type Runner = { default?: unknown; initSync: (o: { module: BufferSource }) => unknown; run_passive_client_vectors: (json: string) => string };

const FILES: { file: string; expected: number; clock: number | null }[] = [
  { file: "passive-client-welcome", expected: 8, clock: Date.UTC(2024, 1, 15) },
  { file: "passive-client-handling-commit", expected: 13, clock: Date.UTC(2025, 1, 25) },
  // Its lifetimes are open ended: it runs on the real clock.
  { file: "passive-client-random", expected: 1, clock: null },
];

const realNow = Date.now;
afterEach(() => {
  Date.now = realNow;
});

describe("RFC 9420 test vectors, ciphersuite 0x0001, on the wasm build", () => {
  let runner: Runner;
  it("loads the vectors build", async () => {
    runner = (await import("../lib/e2ee/wasm/vectors-pkg/vectors.js")) as unknown as Runner;
    runner.initSync({ module: readFileSync(path.join(WASM_DIR, "vectors-pkg/vectors_bg.wasm")) });
  });

  for (const { file, expected, clock } of FILES) {
    it(`${file}: every vector passes`, () => {
      const json = readFileSync(path.join(WASM_DIR, "vectors", `${file}.json`), "utf8");
      if (clock !== null) Date.now = () => clock;
      const result = JSON.parse(runner.run_passive_client_vectors(json)) as { ran: number; passed: number; failed: unknown[] };
      expect(result.failed).toEqual([]);
      expect(result.ran).toBe(expected);
      expect(result.passed).toBe(expected);
    }, 60_000); // real cryptography: a busy machine needs more than the default five seconds
  }
});
