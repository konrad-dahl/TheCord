/**
 * The browser side of the second factor: the calls to /api/user/second-factor and the two WebAuthn ceremonies. No
 * server code is imported here (this file ends up in the page's bundle).
 */

const BASE = "/api/user/second-factor";

export type Reply<T = Record<string, unknown>> = { ok: true; status: number; data: T } | { ok: false; status: number; error: string; data: Record<string, unknown> };

export async function post<T = Record<string, unknown>>(path: string, body: unknown = {}, send: typeof fetch = fetch): Promise<Reply<T>> {
  const response = await send(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok) return { ok: true, status: response.status, data: data as T };
  return { ok: false, status: response.status, error: typeof data.error === "string" ? data.error : "failed", data };
}

const toB64u = (buffer: ArrayBuffer): string => {
  let text = "";
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text).replace(/[+/]/g, (char) => (char === "+" ? "-" : "_")).replace(/=+$/, "");
};
const fromB64u = (text: string): ArrayBuffer => {
  const standard = text.replace(/[-_]/g, (char) => (char === "-" ? "+" : String.fromCharCode(47)));
  const raw = atob(standard + "=".repeat((4 - (text.length % 4)) % 4));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out.buffer;
};

export const passkeysSupported = (): boolean => typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined" && Boolean(navigator.credentials);

/** Thrown when the person closes the browser's passkey dialog or the browser refuses. */
export class PasskeyCancelled extends Error {}

type CreationOptions = {
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  challenge: string;
  pubKeyCredParams: { type: "public-key"; alg: number }[];
  timeout: number;
  attestation: AttestationConveyancePreference;
  excludeCredentials: { type: "public-key"; id: string; transports?: AuthenticatorTransport[] }[];
  authenticatorSelection: AuthenticatorSelectionCriteria;
};

/** navigator.credentials.create with the server's options, as the body POST .../passkeys/register/verify takes it. */
export async function createPasskey(options: CreationOptions) {
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.create({
      publicKey: {
        ...options,
        challenge: fromB64u(options.challenge),
        user: { ...options.user, id: fromB64u(options.user.id) },
        excludeCredentials: options.excludeCredentials.map((key) => ({ ...key, id: fromB64u(key.id) })),
        // The PRF extension is asked for so the recovery card can use it later; whether it was offered is recorded, its output is not used.
        extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch {
    throw new PasskeyCancelled();
  }
  if (!credential) throw new PasskeyCancelled();
  const response = credential.response as AuthenticatorAttestationResponse;
  const extensions = credential.getClientExtensionResults() as { prf?: { enabled?: boolean } };
  return {
    id: credential.id,
    clientDataJSON: toB64u(response.clientDataJSON),
    attestationObject: toB64u(response.attestationObject),
    transports: typeof response.getTransports === "function" ? response.getTransports() : [],
    extensions: { prf: { enabled: extensions.prf?.enabled === true } },
  };
}

type RequestOptions = {
  rpId: string;
  challenge: string;
  timeout: number;
  userVerification: UserVerificationRequirement;
  allowCredentials: { type: "public-key"; id: string; transports?: AuthenticatorTransport[] }[];
};

/** navigator.credentials.get with the server's options, as the `credential` of POST .../verify takes it. */
export async function getPasskey(options: RequestOptions) {
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey: { ...options, challenge: fromB64u(options.challenge), allowCredentials: options.allowCredentials.map((key) => ({ ...key, id: fromB64u(key.id) })) },
    })) as PublicKeyCredential | null;
  } catch {
    throw new PasskeyCancelled();
  }
  if (!credential) throw new PasskeyCancelled();
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    clientDataJSON: toB64u(response.clientDataJSON),
    authenticatorData: toB64u(response.authenticatorData),
    signature: toB64u(response.signature),
  };
}

/** The whole passkey check: ask for a challenge, have the browser sign it, hand it to the server. */
export async function verifyWithPasskey(): Promise<Reply> {
  const options = await post<RequestOptions>("/passkeys/authenticate/options");
  if (!options.ok) return options;
  const credential = await getPasskey(options.data);
  return post("/verify", { method: "passkey", credential });
}

/** The passkey was used but the authenticator gave no PRF output (it was made without the extension, or this browser does not pass it). */
export class PasskeyWithoutPrf extends Error {}

/**
 * One passkey prompt that does two jobs: it shows the second step (the assertion goes to POST .../verify, which gives the session a
 * fresh proof: the step-up the recovery routes ask for) and it asks the authenticator for its PRF output for the fixed salt of the
 * recovery (`salt`, from `prfSalt()` in src/lib/e2ee/recovery.ts). The output is 32 bytes that never leave the browser; the page hands
 * it to the end-to-end encryption worker, which wraps the recovery key under it or opens a wrap with it.
 */
export async function unlockWithPasskey(salt: Uint8Array): Promise<{ credentialId: string; prfOutput: Uint8Array }> {
  const options = await post<RequestOptions>("/passkeys/authenticate/options");
  if (!options.ok) throw new Error(options.error);
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey: {
        ...options.data,
        challenge: fromB64u(options.data.challenge),
        allowCredentials: options.data.allowCredentials.map((key) => ({ ...key, id: fromB64u(key.id) })),
        extensions: { prf: { eval: { first: salt as BufferSource } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch {
    throw new PasskeyCancelled();
  }
  if (!credential) throw new PasskeyCancelled();
  const extensions = credential.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } };
  const first = extensions.prf?.results?.first;
  if (!first || first.byteLength !== 32) throw new PasskeyWithoutPrf();
  const response = credential.response as AuthenticatorAssertionResponse;
  const verified = await post("/verify", {
    method: "passkey",
    credential: { id: credential.id, clientDataJSON: toB64u(response.clientDataJSON), authenticatorData: toB64u(response.authenticatorData), signature: toB64u(response.signature) },
  });
  if (!verified.ok) throw new Error(verified.error);
  return { credentialId: credential.id, prfOutput: new Uint8Array(first) };
}
