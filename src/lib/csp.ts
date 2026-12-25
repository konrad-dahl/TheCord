// The Content-Security-Policy of the pages, and the headers every response carries. This file imports nothing from the
// app (no "@/" alias), because next.config.ts reads it as well as the proxy.

/**
 * The policy of an answer that is data and not a page (JSON, a file, a redirect, a refusal): it can load and run nothing.
 * It is also what the file routes already say (`default-src 'none'; sandbox`), so the one next.config.ts adds to them
 * changes nothing there.
 */
export const DATA_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; sandbox";

/**
 * The headers every response carries, whichever route or file answers (next.config.ts). The Content-Security-Policy
 * of a page is not among them, because it holds a nonce that is new for every request (see pageCsp).
 */
export const BASE_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Only the voice channel needs a device, and only the microphone. A page, or a frame in it, cannot ask for the rest.
  {
    key: "Permissions-Policy",
    value:
      "microphone=(self), camera=(), geolocation=(), display-capture=(), payment=(), usb=(), serial=(), bluetooth=(), " +
      "midi=(), interest-cohort=()",
  },
  // A window that was opened from here, or that opened this one, cannot reach it through window.opener. Popups opened
  // from here (a sign-in provider's window) keep their own group, so the sign-in still works.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  // Only this origin may embed what it serves (its scripts, pictures and files).
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
];

/**
 * The header a page's policy is sent in: enforced. A changed policy goes out first with this set to
 * "Content-Security-Policy-Report-Only", where the browser reports what it would block and blocks nothing, and is
 * enforced again only after a real sign-in has run under it with no violation (this one: 2026-12-15, signed out and
 * signed in, chat, live streams, an image upload and the legal pages). The request header the proxy passes to Next
 * keeps its own name, because Next reads the nonce from either one.
 */
export const PAGE_CSP_HEADER = "Content-Security-Policy";

/** A fresh nonce: 16 random bytes in base64, which holds none of the characters Next and Clerk refuse in one. */
export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/** The address (scheme and host) of a URL, or null if it is empty or not a URL. */
function originOf(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

/** Clerk's Frontend API host, which the publishable key holds (`pk_live_` + base64 of the host + `$`). */
export function clerkFrontendOrigin(publishableKey: string | undefined): string | null {
  const match = /^pk_(?:test|live)_(.+)$/.exec(publishableKey?.trim() ?? "");
  if (!match?.[1]) return null;
  try {
    const host = atob(match[1]).replace(/\$+$/, "");
    return /^[a-z0-9.-]+$/i.test(host) ? `https://${host}` : null;
  } catch {
    return null;
  }
}

/** The hosts of Clerk Protect, Clerk's abuse protection, which the sign-in loads a script from and reports to. */
const CLERK_PROTECT = ["https://cdn.protect.clerk.com", "https://*.client.protect.clerk.com"];
/** Clerk Protect probes its host on several ports (8443, 18443, 2082 and 992 seen live), so it is allowed on any. */
const CLERK_PROTECT_PROBE = "https://*.client.protect.clerk.com:*";

export interface PageCspOptions {
  nonce: string;
  /** Clerk's publishable key; without one (demo mode) no Clerk host is allowed. */
  publishableKey?: string;
  /** The voice server's address (ws, wss, http or https), when there is one. */
  voiceUrl?: string;
  /** Development needs eval for React's debugging; a production build never gets it. */
  development?: boolean;
  /** Further hosts the page may read from (fetch), for the one page that needs them. */
  connectExtra?: string[];
}

/**
 * The policy of a page. Scripts run if they come from this origin, carry the nonce, or come from one of Clerk's hosts; a
 * script written into the page without the nonce does not run, and 'unsafe-inline' is not allowed for scripts. There is
 * no 'strict-dynamic': with it a browser ignores the host list, and Clerk writes its own script tags into the page
 * without the nonce, so sign-in stopped (live 2026-12-15). Clerk Protect loads its script from a host of its
 * own under *.client.protect.clerk.com and talks to it there. Styles keep 'unsafe-inline', because React's style
 * attributes and Clerk's widgets set them.
 */
export function pageCsp({ nonce, publishableKey, voiceUrl, development, connectExtra = [] }: PageCspOptions): string {
  const clerk = clerkFrontendOrigin(publishableKey);
  const voice = originOf(voiceUrl);
  // The voice server is reached over a WebSocket and over HTTP, whichever of the two the address is written as.
  const voiceSources = voice ? (/^(https|wss):/.test(voice) ? ["https:", "wss:"] : ["http:", "ws:"]).map((scheme) => voice.replace(/^[a-z]+:/, scheme)) : [];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      "'self'",
      `'nonce-${nonce}'`,
      ...(clerk ? [clerk, ...CLERK_PROTECT, "https://challenges.cloudflare.com"] : []),
      ...(development ? ["'unsafe-eval'"] : []),
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", "https://img.clerk.com"],
    "font-src": ["'self'"],
    "media-src": ["'self'", "blob:"],
    "connect-src": [
      "'self'",
      ...(clerk
        ? [clerk, ...CLERK_PROTECT, CLERK_PROTECT_PROBE, "https://clerk-telemetry.com", "https://*.clerk-telemetry.com", "https://img.clerk.com"]
        : []),
      ...voiceSources,
      ...connectExtra,
    ],
    "frame-src": clerk ? ["'self'", "https://challenges.cloudflare.com"] : ["'none'"],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  const policy = Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(" ")}`)
    .join("; ");
  return development ? policy : `${policy}; upgrade-insecure-requests`;
}

export interface ChatCspOptions {
  /** The voice server's address (ws, wss, http or https), when there is one. */
  voiceUrl?: string;
  /** Development needs eval for React's debugging; a production build never gets it. */
  development?: boolean;
}

/**
 * The policy of a page on the chat origin, the one that holds the key store. No third party appears in it: scripts come
 * from this origin's files (and WebAssembly may compile), with no nonce and no inline script, and the page may talk to this origin and the voice
 * server only, so there is no Clerk host in any directive. `base-uri` is closed and so are frames, in and out.
 */
export function chatCsp({ voiceUrl, development }: ChatCspOptions): string {
  const voice = originOf(voiceUrl);
  const voiceSources = voice ? (/^(https|wss):/.test(voice) ? ["https:", "wss:"] : ["http:", "ws:"]).map((scheme) => voice.replace(/^[a-z]+:/, scheme)) : [];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'wasm-unsafe-eval'", ...(development ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'"],
    "media-src": ["'self'", "blob:"],
    "connect-src": ["'self'", ...voiceSources],
    "frame-src": ["'none'"],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'none'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  const policy = Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(" ")}`)
    .join("; ");
  return development ? policy : `${policy}; upgrade-insecure-requests`;
}

/**
 * What the chat origin says in place of the main origin's value, on every page the proxy answers. The main origin lets a
 * sign-in provider's popup keep its own group; the chat origin opens none and shares no window with anything.
 */
export const CHAT_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];
