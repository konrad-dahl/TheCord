/**
 * The worker that encrypts and decrypts the frames of a call, as a file of this origin: both builds bundle it from the
 * `new Worker(new URL("./e2ee.worker.ts", …))` in livekit-transport.ts. The library's worker is patched
 * (patches/livekit-client@2.26.3.patch) so that a frame is neither sent nor played unencrypted.
 */
import "livekit-client/e2ee-worker";
