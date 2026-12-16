import type { NextConfig } from "next";

import { API_NO_STORE, API_NO_STORE_SOURCE } from "./src/lib/api-cache";
import { BASE_HEADERS, DATA_CSP } from "./src/lib/csp";

// HSTS is set by the server's edge (Caddy), so it is not repeated here. The Content-Security-Policy of a page holds a
// nonce for each request, so the proxy sets it (src/proxy.ts); the routes under /api answer data and get the policy
// that allows nothing, which also reaches the four upload routes that run outside the proxy.

const nextConfig: NextConfig = {
  // The test that builds the app in production mode (src/__tests__/production-build.test.ts) builds into a folder of its own, so it
  // never overwrites the .next of a running dev server, and leaves the type check to `tsc` and the image build.
  distDir: process.env.THECORD_BUILD_TEST_DIR || ".next",
  typescript: { ignoreBuildErrors: Boolean(process.env.THECORD_BUILD_TEST_DIR) },
  // A self-contained server bundle: the production image copies .next/standalone and runs server.js.
  output: "standalone",
  // One 404 page above the separate Swedish and English root layouts (see src/app/global-not-found.tsx).
  experimental: {
    globalNotFound: true,
    // proxy.ts runs on nearly every request, and Next copies a request body for it into memory, up to this size (10 MB by
    // default), before anyone is asked who is calling; a body over it reaches the route cut off, without an error. So the
    // size is what any visitor can make us hold per request, and it is 1 MB (MAX_BODY_BYTES in src/lib/body-limit.ts,
    // which proxy.ts also answers 413 on, when a request says it is bigger). The upload routes, which take up to 25 MB,
    // are not run through the proxy at all (see the matcher in src/proxy.ts), so they are not limited by this.
    proxyClientMaxBodySize: "1mb",
    // Next puts `integrity` on the scripts it writes into a page when the build holds the hashes (.next/server/
    // subresource-integrity-manifest.json). Its own plugin writes them for webpack only, so under Turbopack
    // scripts/build-manifest.mjs writes the file after the build (docs/build-verification.md). Without the file, nothing changes.
    sri: { algorithm: "sha384" },
  },
  async headers() {
    return [
      { source: "/:path*", headers: [...BASE_HEADERS] },
      // The chat client's build-pinning worker: never kept by a cache, allowed the whole origin, and itself allowed to reach this origin only
      {
        source: "/chat-sw.js",
        headers: [
          { key: "Service-Worker-Allowed", value: "/" },
          { key: "Cache-Control", value: "no-cache" },
          { key: "Content-Security-Policy", value: "default-src 'none'; connect-src 'self'" },
        ],
      },
      { source: "/api/:path*", headers: [{ key: "Content-Security-Policy", value: DATA_CSP }] },
      // An answer from /api is for the person who asked: never kept by a cache. The files, the pictures and the streams say their own.
      { source: API_NO_STORE_SOURCE, headers: [{ key: "Cache-Control", value: API_NO_STORE }] },
    ];
  },
};

export default nextConfig;
