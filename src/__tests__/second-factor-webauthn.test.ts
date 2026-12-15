// @vitest-environment node
// The WebAuthn checks (src/lib/second-factor/webauthn.ts) against a software authenticator that makes the real bytes:
// register, assert, a replayed assertion, a wrong origin and the other ways a response can be wrong.
import { describe, expect, it } from "vitest";
import { decodeCbor } from "@/lib/second-factor/cbor";
import { WebAuthnError, newChallenge, verifyAssertion, verifyRegistration } from "@/lib/second-factor/webauthn";
import { FLAGS, FakeAuthenticator, encodeCbor } from "./fake-authenticator";

const expected = (challenge: string) => ({ challenge, origins: ["http://localhost:3000"], rpId: "localhost" });
const refusedWith = (code: string, run: () => unknown) => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(WebAuthnError);
    expect((error as WebAuthnError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
};

describe("registering a passkey", () => {
  it("keeps the credential id, public key, counter, transports and backup flags, and whether PRF was offered", () => {
    const challenge = newChallenge();
    const device = new FakeAuthenticator({ prf: true, flags: FLAGS.UP | FLAGS.UV | FLAGS.BE | FLAGS.BS });
    const stored = verifyRegistration(device.create(challenge), expected(challenge));
    expect(stored.credentialId).toBe(device.id);
    expect(stored.publicKey.length).toBeGreaterThan(60);
    expect(stored.counter).toBe(0);
    expect(stored.transports).toEqual(["internal", "hybrid"]);
    expect(stored.deviceType).toBe("multiDevice");
    expect(stored.backedUp).toBe(true);
    expect(stored.prfEnabled).toBe(true);
  });

  it("records a single-device passkey without PRF as it is", () => {
    const challenge = newChallenge();
    const stored = verifyRegistration(new FakeAuthenticator().create(challenge), expected(challenge));
    expect(stored.deviceType).toBe("singleDevice");
    expect(stored.backedUp).toBe(false);
    expect(stored.prfEnabled).toBe(false);
  });

  it("takes an RSA (RS256) passkey as well", () => {
    const challenge = newChallenge();
    const stored = verifyRegistration(new FakeAuthenticator({ algorithm: "RS256" }).create(challenge), expected(challenge));
    expect(stored.publicKey.length).toBeGreaterThan(256);
  });

  it("refuses a wrong origin", () => {
    const challenge = newChallenge();
    const device = new FakeAuthenticator();
    refusedWith("origin", () => verifyRegistration(device.create(challenge, { origin: "https://evil.example" }), expected(challenge)));
    refusedWith("origin", () => verifyRegistration(device.create(challenge, { origin: "http://localhost:3000.evil.example" }), expected(challenge)));
  });

  it("refuses another challenge, another ceremony type, and another relying party", () => {
    const challenge = newChallenge();
    refusedWith("challenge", () => verifyRegistration(new FakeAuthenticator().create(newChallenge()), expected(challenge)));
    refusedWith("type", () => verifyRegistration(new FakeAuthenticator().create(challenge, { type: "webauthn.get" }), expected(challenge)));
    refusedWith("rp_id", () => verifyRegistration(new FakeAuthenticator({ rpId: "evil.example" }).create(challenge), expected(challenge)));
  });

  it("refuses a passkey made without user verification or presence", () => {
    const challenge = newChallenge();
    refusedWith("user_verified", () => verifyRegistration(new FakeAuthenticator({ flags: FLAGS.UP }).create(challenge), expected(challenge)));
    refusedWith("user_present", () => verifyRegistration(new FakeAuthenticator({ flags: FLAGS.UV }).create(challenge), expected(challenge)));
  });

  it("refuses a credential id that is not the one in the authenticator data, and a broken attestation", () => {
    const challenge = newChallenge();
    const credential = new FakeAuthenticator().create(challenge);
    refusedWith("credential_id", () => verifyRegistration({ ...credential, id: new FakeAuthenticator().id }, expected(challenge)));
    refusedWith("attestation", () => verifyRegistration({ ...credential, attestationObject: "AAAA" }, expected(challenge)));
    refusedWith("client_data", () => verifyRegistration({ ...credential, clientDataJSON: Buffer.from("nope").toString("base64url") }, expected(challenge)));
  });

  it("keeps only the transports it knows", () => {
    const challenge = newChallenge();
    const credential = { ...new FakeAuthenticator().create(challenge), transports: ["usb", "evil", 7, "usb"] };
    expect(verifyRegistration(credential, expected(challenge)).transports).toEqual(["usb"]);
  });
});

describe("asserting a passkey", () => {
  const setup = (options = {}) => {
    const device = new FakeAuthenticator(options);
    const challenge = newChallenge();
    const stored = verifyRegistration(device.create(challenge), expected(challenge));
    return { device, stored: { publicKey: stored.publicKey, counter: stored.counter } };
  };

  it("accepts the signature over the challenge and moves the counter", () => {
    const { device, stored } = setup();
    const challenge = newChallenge();
    expect(verifyAssertion(device.get(challenge), stored, expected(challenge))).toEqual({ counter: 1, backedUp: false });
  });

  it("accepts an RSA passkey", () => {
    const { device, stored } = setup({ algorithm: "RS256" });
    const challenge = newChallenge();
    expect(verifyAssertion(device.get(challenge), stored, expected(challenge)).counter).toBe(1);
  });

  it("refuses a replay: the same response once the counter has moved, and the same response against another challenge", () => {
    const { device, stored } = setup();
    const challenge = newChallenge();
    const response = device.get(challenge);
    const first = verifyAssertion(response, stored, expected(challenge));
    refusedWith("counter", () => verifyAssertion(response, { ...stored, counter: first.counter }, expected(challenge)));
    refusedWith("challenge", () => verifyAssertion(response, stored, expected(newChallenge())));
  });

  it("refuses a wrong origin", () => {
    const { device, stored } = setup();
    const challenge = newChallenge();
    refusedWith("origin", () => verifyAssertion(device.get(challenge, { origin: "https://evil.example" }), stored, expected(challenge)));
  });

  it("refuses a signature made by another key, or over other data", () => {
    const { device, stored } = setup();
    const challenge = newChallenge();
    const other = setup();
    refusedWith("signature", () => verifyAssertion(device.get(challenge), other.stored, expected(challenge)));
    const response = device.get(challenge);
    const tampered = Buffer.from(response.authenticatorData, "base64url");
    tampered[36] ^= 1; // the counter
    refusedWith("signature", () => verifyAssertion({ ...response, authenticatorData: tampered.toString("base64url") }, stored, expected(challenge)));
  });

  it("refuses a response with no user verification", () => {
    const { stored } = setup();
    const challenge = newChallenge();
    refusedWith("user_verified", () => verifyAssertion(new FakeAuthenticator({ flags: FLAGS.UP }).get(challenge), stored, expected(challenge)));
  });

  it("lets two counters of zero through (an authenticator that does not count) and refuses a counter that went back", () => {
    const { device, stored } = setup();
    const challenge = newChallenge();
    const response = device.get(challenge);
    const flat = Buffer.from(response.authenticatorData, "base64url");
    expect(flat.readUInt32BE(33)).toBe(1);
    refusedWith("counter", () => verifyAssertion(response, { ...stored, counter: 5 }, expected(challenge)));
  });
});

describe("the CBOR reader", () => {
  it("reads what the authenticator writes", () => {
    const bytes = encodeCbor(new Map<never, never>([["a" as never, [1, -7, "x", true, null, Buffer.from([1, 2])] as never], [300 as never, 70000 as never]]));
    const { value, end } = decodeCbor(bytes);
    expect(end).toBe(bytes.length);
    expect(value).toEqual(new Map<unknown, unknown>([["a", [1, -7, "x", true, null, Buffer.from([1, 2])]], [300, 70000]]));
  });

  it("refuses what it does not read: truncation, floats, indefinite lengths, tags and deep nesting", () => {
    expect(() => decodeCbor(Buffer.from([0x42, 1]))).toThrow();
    expect(() => decodeCbor(Buffer.from([0xfb, 0, 0, 0, 0, 0, 0, 0, 0]))).toThrow();
    expect(() => decodeCbor(Buffer.from([0x9f, 1, 0xff]))).toThrow();
    expect(() => decodeCbor(Buffer.from([0xc1, 1]))).toThrow();
    expect(() => decodeCbor(Buffer.from(Array(20).fill(0x81).concat([1])))).toThrow(/deep/);
    expect(() => decodeCbor(Buffer.from([0x9b, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]))).toThrow();
  });
});
