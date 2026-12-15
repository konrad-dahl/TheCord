// The address of a request, handed from the proxy to the pages that cannot see it. The 404 page for an address that
// matches no route (src/app/global-not-found.tsx) gets no params and no pathname from Next, and the address decides the
// language, so the proxy copies the pathname into this request header on every request.
export const PATH_HEADER = "x-site-path";

/** A copy of the request's headers carrying the pathname. The header is always set here, so a value a client sends is replaced. */
export function withPath(headers: Headers, pathname: string): Headers {
  const copy = new Headers(headers);
  copy.set(PATH_HEADER, pathname);
  return copy;
}
