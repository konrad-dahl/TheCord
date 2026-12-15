/**
 * The raw body of a request, up to `max` bytes. `null` when it is longer: the stream is cancelled at the first byte past the
 * limit, so a body that does not say its size is never held whole. A request that declares a size over the limit is refused
 * by the caller before this reads anything.
 */
export async function readBytesUpTo(request: Request, max: number): Promise<Buffer | null> {
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

/** The size a request says its body has, or null when it says none or says something that is not a number. */
export function declaredLength(headers: Headers): number | null {
  const raw = headers.get("content-length");
  if (raw === null || !/^\d{1,15}$/.test(raw)) return null;
  return Number(raw);
}
