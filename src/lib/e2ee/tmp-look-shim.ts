// Temporary: fills in the one Web Crypto call the pod's browser lacks, so the pages can be looked at. Removed afterwards.
const P = BigInt(2) ** BigInt(255) - BigInt(19);
const mod = (a: bigint) => ((a % P) + P) % P;
const pow = (b: bigint, e: bigint) => { let r = BigInt(1); let x = mod(b); for (let k = e; k > BigInt(0); k >>= BigInt(1)) { if (k & BigInt(1)) r = mod(r * x); x = mod(x * x); } return r; };
const inv = (a: bigint) => pow(a, P - BigInt(2));
const D = mod(BigInt(-121665) * inv(BigInt(121666)));
type Pt = [bigint, bigint];
const add = ([x1, y1]: Pt, [x2, y2]: Pt): Pt => { const t = mod(D * x1 * x2 * y1 * y2); return [mod((x1 * y2 + x2 * y1) * inv(mod(BigInt(1) + t))), mod((y1 * y2 + x1 * x2) * inv(mod(BigInt(1) - t)))]; };
const B: Pt = [BigInt("15112221349535400772501151409588531511454012693041857206046113283949847762202"), BigInt("46316835694926478169428394003475163141307993866256225615783033603165251855960")];
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function publicOf(seed: Uint8Array) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-512", seed as BufferSource)).slice(0, 32);
  h[0] &= 248; h[31] &= 127; h[31] |= 64;
  let k = BigInt(0);
  for (let i = 31; i >= 0; i--) k = (k << BigInt(8)) | BigInt(h[i]);
  let r: Pt = [BigInt(0), BigInt(1)];
  let q = B;
  for (; k > BigInt(0); k >>= BigInt(1)) { if (k & BigInt(1)) r = add(r, q); q = add(q, q); }
  let y = r[1] | ((r[0] & BigInt(1)) << BigInt(255));
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) { out[i] = Number(y & BigInt(255)); y >>= BigInt(8); }
  return out;
}
const seeds = new WeakMap<CryptoKey, Uint8Array>();
const proto = Object.getPrototypeOf(crypto.subtle);
const importKey = proto.importKey;
const exportKey = proto.exportKey;
proto.importKey = async function (format: string, data: Uint8Array, algorithm: { name?: string }, ...rest: unknown[]) {
  const key = await importKey.call(this, format, data, algorithm, ...rest);
  if (format === "pkcs8" && algorithm?.name === "Ed25519") seeds.set(key, new Uint8Array(data).slice(-32));
  return key;
};
proto.exportKey = async function (format: string, key: CryptoKey) {
  const seed = seeds.get(key);
  if (format === "jwk" && seed) return { kty: "OKP", crv: "Ed25519", d: b64(seed), x: b64(await publicOf(seed)) };
  return exportKey.call(this, format, key);
};
export {};
