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
    // proxy.ts runs on every request, and Next copies a request body for it only up to this size (10 MB by default) and
    // hands the route a cut-off body without an error. A file is sent as the body of a request and may be 25 MB
    // (MAX_FILE_BYTES in src/lib/attachments.ts), so the copy has to be bigger than that. It is one MB bigger: a body
    // cut at the end of the copy is still over the limit, and the route refuses it. The routes enforce the real limit.
    proxyClientMaxBodySize: "26mb",
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
