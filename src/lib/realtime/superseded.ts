/**
 * The last event of a server stream that the server closed because the person opened more streams than the limit
 * allows (lib/limits.ts). It is not published on the bus: the stream route writes it to the one stream it closes.
 * A client that gets it stops reconnecting until the person comes back to the tab or acts.
 */
export const STREAM_SUPERSEDED = "stream.superseded";

/** The frame the route writes before it closes the evicted stream. */
export const STREAM_SUPERSEDED_FRAME = `event: ${STREAM_SUPERSEDED}\ndata: ${JSON.stringify({ type: STREAM_SUPERSEDED })}\n\n`;
