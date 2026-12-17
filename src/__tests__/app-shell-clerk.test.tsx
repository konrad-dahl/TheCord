// The page frame mounts Clerk's provider for a request with a session and for the sign-in and invite pages, and for no other:
// a visitor on a public page gets no provider, so no Clerk script (docs/architecture.md, "Where Clerk loads").
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ path: "/", userId: null as string | null, mode: "clerk", drafts: 0 }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-site-path": state.path }) }));
vi.mock("@clerk/nextjs", () => ({ ClerkProvider: ({ children }: { children: ReactNode }) => <div data-clerk-provider="">{children}</div> }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: state.userId }) }));
vi.mock("@clerk/localizations", () => ({ svSE: {} }));
vi.mock("@konrad-dahl/clerk-kit/account", () => ({ accountAppearance: () => ({}) }));
vi.mock("@konrad-dahl/clerk-kit/localization", () => ({ withSwedishGaps: (value: unknown) => value }));
vi.mock("@konrad-dahl/clerk-kit/account.css", () => ({}));
vi.mock("@/styles/theme.scss", () => ({}));
vi.mock("@/lib/auth", () => ({ appAuth: { get mode() { return state.mode; } } }));
vi.mock("@/lib/auth-mode", () => ({ isDemoAuth: false, DEMO_SIGNED_OUT: "signed-out" }));
vi.mock("@/site/fonts", () => ({ fontClasses: "" }));
vi.mock("@/components/Header", () => ({ default: ({ clerk }: { clerk?: boolean }) => <header data-header-clerk={String(Boolean(clerk))} /> }));
vi.mock("@/site/SiteFrame", () => ({
  default: ({ header, children }: { header: (user: null) => ReactNode; children: ReactNode }) => (
    <div>
      {header(null)}
      {children}
    </div>
  ),
}));
vi.mock("@/components/auth/ClearDraftsWhenSignedOut", () => ({ default: () => <i data-clear="signed-out" /> }));
vi.mock("@/components/auth/ClearDraftsWithoutClerk", () => ({ default: () => <i data-clear="without-clerk" /> }));

import AppShell from "@/site/AppShell";

async function html(path: string) {
  state.path = path;
  return renderToStaticMarkup(await AppShell({ lang: "sv", children: <p>page</p> }));
}

beforeEach(() => {
  state.path = "/";
  state.userId = null;
  state.mode = "clerk";
});

describe("AppShell", () => {
  it.each(["/", "/en", "/integritet", "/en/privacy", "/villkor", "/en/terms", "/riktlinjer", "/rapportera", "/tillganglighet", "/anmalan", "/om", "/sw.js"])(
    "mounts no Clerk provider for a visitor on %s",
    async (path) => {
      const out = await html(path);
      expect(out).not.toContain("data-clerk-provider");
      expect(out).toContain('data-header-clerk="false"');
      expect(out).toContain('data-clear="without-clerk"');
      expect(out).toContain("<p>page</p>");
    },
  );

  it.each(["/logga-in", "/en/sign-in", "/invite", "/en/invite"])("mounts the provider on %s, the pages where a visitor signs in", async (path) => {
    const out = await html(path);
    expect(out).toContain("data-clerk-provider");
    expect(out).toContain('data-header-clerk="true"');
    expect(out).toContain('data-clear="signed-out"');
  });

  it.each(["/", "/integritet", "/servers", "/settings"])("mounts the provider on %s for a request that carries a session", async (path) => {
    state.userId = "user_1";
    const out = await html(path);
    expect(out).toContain("data-clerk-provider");
    expect(out).toContain('data-header-clerk="true"');
    expect(out).not.toContain("without-clerk");
  });

  it("never mounts Clerk in demo mode, which has none", async () => {
    state.mode = "demo";
    state.userId = "user_1";
    expect(await html("/logga-in")).not.toContain("data-clerk-provider");
    expect(await html("/servers")).not.toContain("without-clerk");
  });
});
