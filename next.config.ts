import type { NextConfig } from "next";

// Security headers every response carries. HSTS is set by the server's edge
// (Caddy), so it is not repeated here.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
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
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
