// @vitest-environment node
// The chat origin (docs/decisions/chat-origin.md): which origin a request came to, which pages are the chat client's, what
// the proxy does with each, and the policy of the origin that holds the keys.
import { NextRequest, type NextResponse } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_HEADER, chatServes, chatTarget, chatSplit, enterUrl, isChatPath, onChatOrigin, originOfRequest, safeChatTarget, startUrl, validateChatOrigin } from "@/lib/chat-origin";
import { CHAT_HEADERS, chatCsp } from "@/lib/csp";

vi.mock("@/lib/session-proxy", () => ({
  createSessionProxy: () => ({
    withMiddleware: (handler: (request: NextRequest, event: unknown, session: { signedIn: boolean }) => Response) => (request: NextRequest) =>
      handler(request, {}, { signedIn: false }),
  }),
}));

const CHAT = "https://chat.thecord.konradsystems.se";
const MAIN = "https://thecord.konradsystems.se";
const ON = { E2EE_ENABLED: "true", CHAT_ORIGIN: CHAT };

function directives(policy: string): Record<string, string[]> {
  return Object.fromEntries(
    policy.split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    }),
  );
}

describe("when the split is on", () => {
  it("is off unless the encryption switch and the chat origin are both set", () => {
    expect(chatSplit({})).toBeNull();
    expect(chatSplit({ CHAT_ORIGIN: CHAT })).toBeNull();
    expect(chatSplit({ E2EE_ENABLED: "true" })).toBeNull();
    expect(chatSplit({ E2EE_ENABLED: "yes", CHAT_ORIGIN: CHAT })).toBeNull();
    expect(chatSplit({ E2EE_ENABLED: "true", CHAT_ORIGIN: "not an address" })).toBeNull();
    expect(chatSplit({ E2EE_ENABLED: "true", CHAT_ORIGIN: MAIN })).toBeNull();
    expect(chatSplit(ON)).toEqual({ chat: CHAT, main: MAIN });
    expect(chatSplit({ ...ON, CHAT_ORIGIN: `${CHAT}/` })).toEqual({ chat: CHAT, main: MAIN });
    expect(chatSplit({ ...ON, MAIN_ORIGIN: "https://main.example" })?.main).toBe("https://main.example");
  });

  it("refuses to start with the chat origin missing from AUTH_ALLOWED_ORIGINS", () => {
    expect(() => validateChatOrigin({})).not.toThrow();
    expect(() => validateChatOrigin({ ...ON, AUTH_ALLOWED_ORIGINS: MAIN })).toThrow(/AUTH_ALLOWED_ORIGINS/);
    expect(() => validateChatOrigin({ ...ON, AUTH_ALLOWED_ORIGINS: `${MAIN}, ${CHAT}/` })).not.toThrow();
    expect(() => validateChatOrigin({ E2EE_ENABLED: "true", CHAT_ORIGIN: "chat" })).toThrow(/not an address/);
  });
});

describe("which origin a request came to", () => {
  const split = { chat: CHAT, main: MAIN };
  it("reads the Host, or the one the edge forwarded, and knows no third", () => {
    expect(originOfRequest(new Headers({ host: "chat.thecord.konradsystems.se" }), split)).toBe("chat");
    expect(originOfRequest(new Headers({ host: "THECORD.konradsystems.se" }), split)).toBe("main");
    expect(originOfRequest(new Headers({ host: "127.0.0.1:3000", "x-forwarded-host": "chat.thecord.konradsystems.se" }), split)).toBe("chat");
    expect(originOfRequest(new Headers({ host: "127.0.0.1:3000" }), split)).toBeNull();
    expect(originOfRequest(new Headers(), split)).toBeNull();
  });
});

describe("which pages are the chat client's", () => {
  it("is the servers and the direct messages in both languages, and nothing else", () => {
    for (const path of ["/servers", "/servers/", "/servers/1/2", "/servers/1/settings", "/meddelanden", "/meddelanden/9", "/en/servers", "/en/servers/1/2", "/en/messages", "/en/messages/7"]) {
      expect(isChatPath(path), path).toBe(true);
    }
    for (const path of ["/", "/en", "/om", "/settings", "/en/settings", "/invite", "/serversX", "/servers-old", "/villkor", "/api/servers", "/chat-enter"]) {
      expect(isChatPath(path), path).toBe(false);
    }
  });

  it("serves the API, the build files and its own pages on the chat origin, and sends the rest away", () => {
    for (const path of ["/servers/1", "/api/e2ee/devices", "/api/health", "/_next/static/chunks/a.js", "/.well-known/thecord/build-key", "/chat-sw.js", "/icon.svg", "/chat-start", "/chat-session", "/chat-shell.html", "/chat-app/assets/main-1a2b3c.js"]) {
      expect(chatServes(path), path).toBe(true);
    }
    for (const path of ["/", "/om", "/settings", "/chat-enter", "/robots.txt", "/apiary", "/chat-shells.html", "/chat-app"]) expect(chatServes(path), path).toBe(false);
  });

  it("goes back to the chat only by a path of a chat page, never an address", () => {
    expect(safeChatTarget("/servers/1/2")).toBe("/servers/1/2");
    expect(safeChatTarget("/en/messages?x=1")).toBe("/en/messages?x=1");
    for (const bad of ["https://evil.example/servers", "//evil.example/servers", "/\\evil.example", "/om", "", null, undefined, "/servers\r\nSet-Cookie: x=1", "servers"]) {
      expect(safeChatTarget(bad), String(bad)).toBe("/servers");
    }
    expect(enterUrl({ chat: CHAT, main: MAIN }, "/servers/a b")).toBe(`${MAIN}/chat-enter?to=%2Fservers%2Fa%20b`);
    expect(enterUrl({ chat: CHAT, main: MAIN }, "/servers", "abc_-")).toBe(`${MAIN}/chat-enter?to=%2Fservers&n=abc_-`);
    // the visitor starts on the chat origin, which is where the nonce of their browser is kept
    expect(startUrl({ chat: CHAT, main: MAIN }, "/servers/a b")).toBe(`${CHAT}/chat-start?to=%2Fservers%2Fa%20b`);
  });
});

describe("which origin a request is for", () => {
  it("is the chat origin by its host when the split is on, and no origin when it is off", () => {
    expect(onChatOrigin(new Headers({ host: "chat.thecord.konradsystems.se" }), ON)).toBe(true);
    expect(onChatOrigin(new Headers({ "x-forwarded-host": "chat.thecord.konradsystems.se", host: "localhost:3000" }), ON)).toBe(true);
    expect(onChatOrigin(new Headers({ host: "thecord.konradsystems.se" }), ON)).toBe(false);
    expect(onChatOrigin(new Headers({ host: "chat.thecord.konradsystems.se" }), { CHAT_ORIGIN: CHAT })).toBe(false);
  });
});

describe("the policy of the chat origin", () => {
  const csp = directives(chatCsp({ voiceUrl: "wss://voice.example.com" }));

  it("lets scripts come from this origin's files only, with wasm, no nonce and no host of anyone else", () => {
    expect(csp["script-src"]).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    const whole = chatCsp({ voiceUrl: "wss://voice.example.com" });
    expect(whole).not.toContain("nonce");
    expect(whole).not.toMatch(/clerk/i);
    expect(whole).not.toContain("cloudflare");
    expect(whole).not.toMatch(/\*/);
  });

  it("talks to this origin and the voice server only, and closes frames, plugins and the base address", () => {
    expect(csp["connect-src"]).toEqual(["'self'", "https://voice.example.com", "wss://voice.example.com"]);
    expect(csp["frame-ancestors"]).toEqual(["'none'"]);
    expect(csp["frame-src"]).toEqual(["'none'"]);
    expect(csp["object-src"]).toEqual(["'none'"]);
    expect(csp["base-uri"]).toEqual(["'none'"]);
    expect(csp["default-src"]).toEqual(["'self'"]);
    expect(csp["script-src"]).not.toContain("'unsafe-inline'");
    expect(csp["script-src"]).not.toContain("'strict-dynamic'");
  });

  it("allows eval in development only, and upgrades requests in production only", () => {
    expect(directives(chatCsp({ development: true }))["script-src"]).toContain("'unsafe-eval'");
    expect(chatCsp({})).toContain("upgrade-insecure-requests");
    expect(chatCsp({ development: true })).not.toContain("upgrade-insecure-requests");
  });

  it("shares no window with anything", () => {
    expect(CHAT_HEADERS).toContainEqual({ key: "Cross-Origin-Opener-Policy", value: "same-origin" });
  });
});

describe("what the proxy does with the two origins", () => {
  afterEach(() => vi.unstubAllEnvs());
  async function ask(url: string, init: { method?: string; headers?: Record<string, string> } = {}) {
    const { default: proxy } = await import("@/proxy");
    const request = new NextRequest(url, { method: init.method, headers: init.headers });
    return (await proxy(request, {} as never)) as NextResponse;
  }
  function on() {
    vi.stubEnv("E2EE_ENABLED", "true");
    vi.stubEnv("CHAT_ORIGIN", CHAT);
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", `pk_test_${btoa("clerk.example.accounts.dev$")}`);
  }

  it("changes nothing while the switch is off: the chat host is served like any other and no page is moved", async () => {
    vi.stubEnv("CHAT_ORIGIN", CHAT);
    for (const [host, path] of [["thecord.konradsystems.se", "/servers/1"], ["chat.thecord.konradsystems.se", "/om"], ["chat.thecord.konradsystems.se", "/servers/1"]]) {
      const response = await ask(`https://${host}${path}`, { headers: { host } });
      expect(response.status, `${host}${path}`).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
      expect(response.headers.get("content-security-policy")).toContain("https:");
    }
  });

  it("sends a chat page asked for on the main origin to the chat origin, with its path and query", async () => {
    on();
    const response = await ask(`${MAIN}/en/servers/1/2?m=5`, { headers: { host: "thecord.konradsystems.se" } });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${CHAT}/en/servers/1/2?m=5`);
    // a write is not a page: it is left to the route, which answers it
    const write = await ask(`${MAIN}/servers/1`, { method: "POST", headers: { host: "thecord.konradsystems.se" } });
    expect(write.headers.get("location")).toBeNull();
  });

  it("sends the main origin's pages asked for on the chat origin back to it", async () => {
    on();
    for (const path of ["/", "/om", "/settings?tab=x", "/chat-enter?to=%2Fservers"]) {
      const response = await ask(`${CHAT}${path}`, { headers: { host: "chat.thecord.konradsystems.se" } });
      expect(response.status, path).toBe(307);
      expect(response.headers.get("location"), path).toBe(`${MAIN}${path}`);
    }
  });

  it("answers a chat page on the chat origin with the fixed shell, under a policy with no Clerk and no nonce, and tells the request so", async () => {
    on();
    const response = await ask(`${CHAT}/servers/1/2`, { headers: { host: "chat.thecord.konradsystems.se" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-rewrite")).toBe(`${CHAT}/chat-shell.html`);
    expect(response.headers.get("x-middleware-request-x-chat-origin")).toBe("1");
    const csp = response.headers.get("content-security-policy")!;
    expect(csp).not.toMatch(/clerk/i);
    expect(csp).not.toContain("nonce");
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
  });

  it("answers an address under the chat pages that is none of them with the same shell and 404", async () => {
    on();
    const response = await ask(`${CHAT}/en/servers/1/2/3/4`, { headers: { host: "chat.thecord.konradsystems.se" } });
    expect(response.status).toBe(404);
    expect(response.headers.get("x-middleware-rewrite")).toBe(`${CHAT}/chat-shell.html`);
    expect(response.headers.get("content-security-policy")).not.toMatch(/clerk/i);
  });

  it("never takes the chat marker from a client, and never sets it on the main origin", async () => {
    on();
    const forged = await ask(`${MAIN}/om`, { headers: { host: "thecord.konradsystems.se", [CHAT_HEADER]: "1" } });
    expect(forged.headers.get("x-middleware-request-x-chat-origin")).toBeNull();
    expect(forged.headers.get("content-security-policy")).toContain("clerk.example.accounts.dev");
    expect(forged.headers.get("cross-origin-opener-policy")).toBeNull();
  });

  it("leaves the shell and its bundle to the chat origin and never redirects them to the main origin", async () => {
    on();
    for (const path of ["/chat-shell.html", "/chat-app/assets/main-1a2b3c.js"]) {
      const response = await ask(`${CHAT}${path}`, { headers: { host: "chat.thecord.konradsystems.se" } });
      expect(response.headers.get("location"), path).toBeNull();
    }
  });

  it("leaves the API and the build files to both origins", async () => {
    on();
    for (const host of ["thecord.konradsystems.se", "chat.thecord.konradsystems.se"]) {
      const response = await ask(`https://${host}/api/servers`, { headers: { host } });
      expect(response.headers.get("location")).toBeNull();
    }
  });
});

describe("where a chat address is drawn", () => {
  it("is the fixed shell for a real address, and the same shell with 404 for any other", () => {
    expect(chatTarget("/servers/1/2")).toEqual({ path: "/chat-shell.html" });
    expect(chatTarget("/servers/1/settings")).toEqual({ path: "/chat-shell.html" });
    expect(chatTarget("/en/messages/7/")).toEqual({ path: "/chat-shell.html" });
    expect(chatTarget("/servers/1/2/3/4")).toEqual({ path: "/chat-shell.html", status: 404 });
    expect(chatTarget("/en/servers/1/2/3")).toEqual({ path: "/chat-shell.html", status: 404 });
  });
});
