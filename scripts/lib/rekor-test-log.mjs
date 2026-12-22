// A transparency log in memory that answers as Rekor does, for the tests and for scripts/preview-build-log.mjs, which have no
// business writing to the public log. It has a key of its own (ECDSA P-256, as Rekor's), a Merkle tree of the entries it holds
// (and a few it was given before them, so a proof has some length), and signs its checkpoint as a note. The worker takes the key
// as a parameter; nothing here is ever used to accept a real build.
import { createHash, generateKeyPairSync, sign } from "node:crypto";

const PAYLOAD_TYPE = "application/vnd.thecord.build-manifest.v1+json";
// DSSE's pre-authentication encoding, written out here on its own so a test of the worker does not check it against itself
const pae = (type, payload) => Buffer.concat([Buffer.from(`DSSEv1 ${Buffer.byteLength(type)} ${type} ${payload.length} `), payload]);

const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts.map((part) => Buffer.from(part)))).digest();
const leafHash = (data) => sha256([0], data);
const nodeHash = (left, right) => sha256([1], left, right);

function splitPoint(n) {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

/** The Merkle tree hash of RFC 6962 over leaf hashes. */
function treeHash(leaves) {
  if (leaves.length === 0) return sha256([]);
  if (leaves.length === 1) return leaves[0];
  const k = splitPoint(leaves.length);
  return nodeHash(treeHash(leaves.slice(0, k)), treeHash(leaves.slice(k)));
}

/** The inclusion path of RFC 6962 for leaf `index`, nearest sibling first. */
function inclusionPath(index, leaves) {
  if (leaves.length <= 1) return [];
  const k = splitPoint(leaves.length);
  return index < k ? [...inclusionPath(index, leaves.slice(0, k)), treeHash(leaves.slice(k))] : [...inclusionPath(index - k, leaves.slice(k)), treeHash(leaves.slice(0, k))];
}

export class TestRekorLog {
  constructor({ origin = "rekor.sigstore.dev - 1000000000000000001", filler = 5 } = {}) {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = privateKey;
    this.publicKeyBase64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    this.origin = origin;
    this.leaves = Array.from({ length: filler }, (_, i) => leafHash(`an earlier entry ${i}`));
    this.bodies = new Map();
  }

  /** The body Rekor writes for a dsse entry: hashes of the payload and the envelope, and the signature with its verifier. */
  static dsseBody({ envelope, publicKeyBase64 }) {
    const parsed = JSON.parse(envelope);
    const pem = `-----BEGIN PUBLIC KEY-----\n${publicKeyBase64.match(/.{1,64}/g).join("\n")}\n-----END PUBLIC KEY-----\n`;
    return {
      apiVersion: "0.0.1",
      kind: "dsse",
      spec: {
        envelopeHash: { algorithm: "sha256", value: sha256(envelope).toString("hex") },
        payloadHash: { algorithm: "sha256", value: sha256(Buffer.from(parsed.payload, "base64")).toString("hex") },
        signatures: [{ signature: parsed.signatures[0].sig, verifier: Buffer.from(pem).toString("base64") }],
      },
    };
  }

  /** Adds an entry with this body and answers it as Rekor does, inclusion proof included; a later entry changes the tree, so the proof is for the tree as it is now. */
  record(body) {
    const bytes = Buffer.from(JSON.stringify(body));
    const index = this.leaves.length;
    this.leaves.push(leafHash(bytes));
    return this.entryAt(index, bytes);
  }

  entryAt(index, bytes) {
    const root = treeHash(this.leaves);
    const text = `${this.origin}\n${this.leaves.length}\n${root.toString("base64")}\n`;
    const keyId = createHash("sha256").update(Buffer.from(this.publicKeyBase64, "base64")).digest().subarray(0, 4);
    const signature = Buffer.concat([keyId, sign("sha256", Buffer.from(text), this.privateKey)]).toString("base64");
    return {
      uuid: sha256(bytes).toString("hex"),
      body: bytes.toString("base64"),
      integratedTime: 1700000000,
      logID: createHash("sha256").update(Buffer.from(this.publicKeyBase64, "base64")).digest("hex"),
      logIndex: index,
      verification: {
        inclusionProof: {
          checkpoint: `${text}\n— rekor.sigstore.dev ${signature}\n`,
          hashes: inclusionPath(index, this.leaves).map((hash) => hash.toString("hex")),
          logIndex: index,
          rootHash: root.toString("hex"),
          treeSize: this.leaves.length,
        },
        signedEntryTimestamp: "",
      },
    };
  }

  /** What `scripts/sign-manifest.mjs` writes and `scripts/log-manifest.mjs` puts in the log, as the entry the log then holds. */
  recordManifest(manifestText, privateKeyPem, publicKeyBase64) {
    const payload = Buffer.from(manifestText, "utf8");
    const signature = sign(null, pae(PAYLOAD_TYPE, payload), privateKeyPem).toString("base64");
    const envelope = JSON.stringify({ payloadType: PAYLOAD_TYPE, payload: payload.toString("base64"), signatures: [{ sig: signature }] });
    return this.record(TestRekorLog.dsseBody({ envelope, publicKeyBase64 }));
  }
}
