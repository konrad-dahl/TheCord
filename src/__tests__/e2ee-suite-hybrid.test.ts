// @vitest-environment node
// The ciphersuite the module speaks is the hybrid 0x004F, MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519: ML-KEM-768 with X25519
// in the key agreement, and the AEAD, hash and signature of suite 0x0001. Every key package the module makes says so, the module
// refuses a key package of the classical suite 0x0001, and a hybrid key package fits the size the server takes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readFrames, utf8 } from "@/lib/e2ee/bytes";
import { KEY_PACKAGE_MAX_BYTES } from "@/lib/e2ee-server/limits";
import { loadModule } from "./e2ee-browser-fakes";

const HYBRID = 0x004f;
const CLASSICAL = 0x0001;

/** A KeyPackage starts with its protocol version (2 bytes) and its ciphersuite (2 bytes), both big-endian. */
const suiteOf = (keyPackage: Uint8Array) => (keyPackage[2] << 8) | keyPackage[3];

describe("the ciphersuite of the module is the hybrid 0x004F", () => {
  it("makes key packages of 0x004F that the module accepts and the server takes", async () => {
    const Mls = await loadModule();
    const device = new Mls();
    device.init_identity(utf8("device-hybrid"));
    const keyPackage = readFrames(device.key_packages(1, false))[1];
    expect(suiteOf(keyPackage)).toBe(HYBRID);
    expect(keyPackage.length).toBeLessThanOrEqual(KEY_PACKAGE_MAX_BYTES);
    const [identity] = readFrames(device.inspect_key_package(keyPackage));
    expect(new TextDecoder().decode(identity)).toBe("device-hybrid");
  });

  it("refuses a key package of the classical suite 0x0001, taken from the RFC 9420 vectors", async () => {
    const Mls = await loadModule();
    const device = new Mls();
    device.init_identity(utf8("device-refuses"));
    const vectors = JSON.parse(readFileSync(join(process.cwd(), "src/lib/e2ee/wasm/vectors/passive-client-random.json"), "utf8")) as {
      cipher_suite: number;
      key_package: string;
    }[];
    const classical = vectors.find((v) => v.cipher_suite === 1);
    expect(classical).toBeDefined();
    // The vector holds an MLSMessage: version (2 bytes), wire format key_package (2 bytes), then the KeyPackage itself
    const message = Uint8Array.from(Buffer.from(classical!.key_package, "hex"));
    expect((message[2] << 8) | message[3]).toBe(5);
    const keyPackage = message.subarray(4);
    expect(suiteOf(keyPackage)).toBe(CLASSICAL);
    expect(() => device.inspect_key_package(keyPackage)).toThrow(/another ciphersuite/);
  });
});
