// @vitest-environment node
// The headers every response carries: a Content-Security-Policy with a nonce on a page (set by the proxy), one that
// allows nothing on data, and the fixed set from next.config.ts on everything.
import { NextRequest, NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import robots from "@/app/robots";
import { SITE } from "@/site/routes";
import { PAGE_CSP_HEADER, clerkFrontendOrigin, generateNonce, pageCsp } from "@/lib/csp";

vi.mock("@/lib/session-proxy", () => ({
  createSessionProxy: () => ({
    withMiddleware: (handler: (request: NextRequest, event: unknown, session: { signedIn: boolean }) => Response) => (request: NextRequest) =>
      handler(request, {}, { signedIn: false }),
  }),
}));

const KEY = `pk_test_${btoa("clerk.example.accounts.dev$")}`;

function directives(policy: string): Record<string, string[]> {
  return Object.fromEntries(
    policy.split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    }),
  );
}

async function configHeaders(path: string) {
  const rules = await nextConfig.headers!();
  const out = new Map<string, string>();
  for (const rule of rules) {
    const pattern = new RegExp(`^${rule.source.replace(/:path\*/, ".*")}$`);
    if (pattern.test(path)) for (const { key, value } of rule.headers) out.set(key.toLowerCase(), value);
  }
  return out;
}

describe("the policy of a page", () => {
  const nonce = generateNonce();
  const csp = directives(pageCsp({ nonce, publishableKey: KEY, voiceUrl: "wss://voice.example.com" }));

  it("limits scripts to this origin, the nonce and Clerk, with no unsafe-inline", () => {
    expect(csp["script-src"]).toEqual(
      expect.arrayContaining(["'self'", `'nonce-${nonce}'`, "https://clerk.example.accounts.dev", "https://challenges.cloudflare.com"]),
    );
    expect(csp["script-src"]).not.toContain("'unsafe-inline'");
    expect(csp["script-src"]).not.toContain("'unsafe-eval'");
    expect(csp["script-src"]).not.toContain("https:");
    expect(csp["script-src"]).not.toContain("*");
  });

  it("lets Clerk's own script tags and Clerk Protect load, which 'strict-dynamic' would block", () => {
    expect(csp["script-src"]).not.toContain("'strict-dynamic'");
    for (const host of ["https://cdn.protect.clerk.com", "https://*.client.protect.clerk.com"]) {
      expect(csp["script-src"]).toContain(host);
      expect(csp["connect-src"]).toContain(host);
    }
    expect(csp["connect-src"]).toContain("https://*.client.protect.clerk.com:*");
    expect(csp["script-src"]).not.toContain("https://*.client.protect.clerk.com:*");
  });

  it("forbids framing, plugins and a changed base address", () => {
    expect(csp["frame-ancestors"]).toEqual(["'none'"]);
    expect(csp["object-src"]).toEqual(["'none'"]);
    expect(csp["base-uri"]).toEqual(["'self'"]);
    expect(csp["default-src"]).toEqual(["'self'"]);
    expect(csp["form-action"]).toEqual(["'self'"]);
  });

  it("lets the page reach Clerk and the voice server and nothing else", () => {
    expect(csp["connect-src"]).toEqual(
      expect.arrayContaining(["'self'", "https://clerk.example.accounts.dev", "wss://voice.example.com", "https://voice.example.com"]),
    );
    expect(csp["connect-src"]).not.toContain("*");
  });

  it("allows no Clerk host without a Clerk key (demo mode)", () => {
    const demo = directives(pageCsp({ nonce }));
    expect(demo["script-src"].join(" ")).not.toMatch(/https:/);
    expect(demo["frame-src"]).toEqual(["'none'"]);
  });

  it("allows eval only in development", () => {
    expect(directives(pageCsp({ nonce, development: true }))["script-src"]).toContain("'unsafe-eval'");
  });

  it("makes a new nonce each time, and a key that is no key gives no host", () => {
    expect(generateNonce()).not.toBe(generateNonce());
    expect(clerkFrontendOrigin("nonsense")).toBeNull();
    expect(clerkFrontendOrigin(KEY)).toBe("https://clerk.example.accounts.dev");
  });
});

describe("what the proxy answers", () => {
  it("sets the policy on a page, on the response and on the request the page is rendered from", async () => {
    const { default: proxy } = await import("@/proxy");
    const request = new NextRequest("https://thecord.example/villkor");
    const response = (await proxy(request, {} as never)) as NextResponse;
    const csp = response.headers.get(PAGE_CSP_HEADER)!;
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    // Next and Clerk read the nonce from the request header the proxy passes on
    const forwarded = response.headers.get("x-middleware-request-content-security-policy");
    expect(forwarded).toBe(csp);
    const second = (await proxy(new NextRequest("https://thecord.example/villkor"), {} as never)) as NextResponse;
    expect(second.headers.get(PAGE_CSP_HEADER)).not.toBe(csp);
  });

  it("gives a page its own policy alone, never the data policy that would stop its scripts", async () => {
    const { default: proxy } = await import("@/proxy");
    for (const path of ["/", "/en", "/villkor", "/en/servers"]) {
      const response = (await proxy(new NextRequest(`https://thecord.example${path}`), {} as never)) as NextResponse;
      const policies = ["Content-Security-Policy", "Content-Security-Policy-Report-Only"]
        .map((name) => response.headers.get(name))
        .filter((value): value is string => value !== null);
      expect(policies).toHaveLength(1);
      expect(policies[0]).toContain("'nonce-");
      expect(policies[0]).not.toContain("default-src 'none'");
    }
  });

  it("answers a request that is too large with a policy that allows nothing", async () => {
    const { default: proxy } = await import("@/proxy");
    const request = new NextRequest("https://thecord.example/api/x", { method: "POST", headers: { "content-length": "5000000" } });
    const response = (await proxy(request, {} as never)) as NextResponse;
    expect(response.status).toBe(413);
    expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
  });
});

describe("what next.config.ts adds to every response", () => {
  it("carries the browser security headers on a page and on the upload routes", async () => {
    for (const path of ["/villkor", "/en/terms", "/servers/1/2", "/api/user/avatar", "/api/servers/1/channels/2/attachments"]) {
      const headers = await configHeaders(path);
      expect(headers.get("permissions-policy"), path).toContain("camera=()");
      expect(headers.get("permissions-policy"), path).toContain("microphone=(self)");
      expect(headers.get("cross-origin-opener-policy"), path).toBe("same-origin-allow-popups");
      expect(headers.get("cross-origin-resource-policy"), path).toBe("same-origin");
      expect(headers.get("x-content-type-options"), path).toBe("nosniff");
      expect(headers.get("x-frame-options"), path).toBe("DENY");
      expect(headers.get("referrer-policy"), path).toBe("strict-origin-when-cross-origin");
    }
  });

  it("gives the routes under /api, the upload routes outside the proxy among them, a policy that allows nothing", async () => {
    for (const path of ["/api/user/avatar", "/api/servers/1/icon", "/api/servers/1/channels/2/attachments", "/api/conversations/1/attachments"]) {
      const policy = directives((await configHeaders(path)).get("content-security-policy")!);
      expect(policy["default-src"], path).toEqual(["'none'"]);
      expect(policy["frame-ancestors"], path).toEqual(["'none'"]);
    }
  });

  it("leaves the policy of a page to the proxy, which holds the nonce", async () => {
    expect((await configHeaders("/villkor")).has("content-security-policy")).toBe(false);
  });
});

describe("what else is sent", () => {
  it("does not say what runs the server", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });

  it("lets a browser keep the chat client's hashed files, and the other public files for a day", async () => {
    const rules = await nextConfig.headers!();
    const cache = (source: string) => rules.find((rule) => rule.source === source)?.headers.find((h) => h.key === "Cache-Control")?.value;
    expect(cache("/chat-app/assets/:path*")).toBe("public, max-age=31536000, immutable");
    expect(cache("/shots/:path*")).toBe("public, max-age=86400");
    // The shell has one name for every build, so it is never kept
    expect(rules.some((rule) => rule.source.includes("chat-shell"))).toBe(false);
  });

  it("has a robots file that names the sitemap and keeps crawlers out of /api", () => {
    expect(robots()).toEqual({ rules: { userAgent: "*", disallow: "/api/" }, sitemap: `${SITE}/sitemap.xml` });
  });
});
