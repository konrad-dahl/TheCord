// How much of a request body the app takes before it knows who is asking. Next copies a request body for the proxy
// (src/proxy.ts) up to `experimental.proxyClientMaxBodySize` in next.config.ts, which must say the same number, so
// the copy a visitor can make us hold is this big and no bigger.

/** The largest body any route takes, except the four upload routes, which the proxy does not run on (the matcher in src/proxy.ts). */
export const MAX_BODY_BYTES = 1024 * 1024;

/** True when the request says, in Content-Length, that its body is over the limit. */
export function declaresTooLargeBody(headers: Headers): boolean {
  const declared = headers.get("content-length");
  if (declared === null) return false;
  const bytes = Number(declared);
  return Number.isFinite(bytes) && bytes > MAX_BODY_BYTES;
}
