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
  experimental: { globalNotFound: true },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
