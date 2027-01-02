import { createHash } from "node:crypto";
import type { NextConfig } from "next";

import { API_NO_STORE, API_NO_STORE_SOURCE } from "./src/lib/api-cache";
import { BASE_HEADERS, DATA_CSP } from "./src/lib/csp";

// HSTS is set by the server's edge (Caddy), so it is not repeated here. The Content-Security-Policy of a page holds a
// nonce for each request, so the proxy sets it (src/proxy.ts); the routes under /api answer data and get the policy
// that allows nothing, which also reaches the four upload routes that run outside the proxy.

// What is in public/ is sent with max-age=0 unless it says otherwise. The chat client's bundle has its content's hash in every
// file name, so a browser keeps it; the other files keep their names when they change, so a browser asks again after a day.
// The chat client's shell and the two workers are left out on purpose: they have to be the newest there are.
const HASHED_CACHE = "public, max-age=31536000, immutable";
const NAMED_CACHE = "public, max-age=86400";
const NAMED_SOURCES = [
  "/shots/:path*",
  "/:file(licenses-npm.txt|licenses-wasm.html|JetBrainsMono-OFL.txt|SchibstedGrotesk-OFL.txt)",
];

// Next draws a random key for each build and salts the names of its server actions with it (the long ids in the client scripts), so
// two builds of one commit differed in one script. This app has no server action of its own, so the key encrypts nothing of ours; a
// build given its commit takes a key derived from the commit instead, and rebuilding the commit gives the same files.
if (process.env.SOURCE_COMMIT && !process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY) {
  process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = createHash("sha256").update(`thecord build ${process.env.SOURCE_COMMIT}`).digest("base64");
}

const nextConfig: NextConfig = {
  // The test that builds the app in production mode (src/__tests__/production-build.test.ts) builds into a folder of its own, so it
  // never overwrites the .next of a running dev server, and leaves the type check to `tsc` and the image build.
  distDir: process.env.THECORD_BUILD_TEST_DIR || ".next",
  typescript: { ignoreBuildErrors: Boolean(process.env.THECORD_BUILD_TEST_DIR) },
  // A self-contained server bundle: the production image copies .next/standalone and runs server.js.
  output: "standalone",
  // No `X-Powered-By`: what runs the server is nobody's to read off each answer
  poweredByHeader: false,
  // The development server writes notes of its own into the project (AGENTS.md) unless it is told not to, here and under experimental
  agentRules: false,
  // Next names a build with a random string, which is written into the names and the contents of the static files, so two builds
  // of one commit never matched. A build given its commit (SOURCE_COMMIT, as the image build and scripts/reproduce-build.mjs do)
  // is named by it, and rebuilding that commit gives the same files (docs/verify-build.md). Without it Next keeps its own name.
  generateBuildId: async () => process.env.SOURCE_COMMIT || null,
  // One 404 page above the separate Swedish and English root layouts (see src/app/global-not-found.tsx).
  experimental: {
    globalNotFound: true,
    agentUpgrade: false,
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
      { source: "/chat-app/assets/:path*", headers: [{ key: "Cache-Control", value: HASHED_CACHE }] },
      ...NAMED_SOURCES.map((source) => ({ source, headers: [{ key: "Cache-Control", value: NAMED_CACHE }] })),
      // The chat client's build-pinning worker: never kept by a cache, allowed the whole origin, and itself allowed to reach this origin only
      {
        source: "/chat-sw.js",
        headers: [
          { key: "Service-Worker-Allowed", value: "/" },
          { key: "Cache-Control", value: "no-cache" },
          { key: "Content-Security-Policy", value: "default-src 'none'; connect-src 'self'" },
        ],
      },
      // The worker that shows a push alert while TheCord is closed: never kept by a cache, and itself allowed to reach nothing
      {
        source: "/push-sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache" },
          { key: "Content-Security-Policy", value: "default-src 'none'" },
        ],
      },
      { source: "/api/:path*", headers: [{ key: "Content-Security-Policy", value: DATA_CSP }] },
      // An answer from /api is for the person who asked: never kept by a cache. The files, the pictures and the streams say their own.
      { source: API_NO_STORE_SOURCE, headers: [{ key: "Cache-Control", value: API_NO_STORE }] },
    ];
  },
};

export default nextConfig;
