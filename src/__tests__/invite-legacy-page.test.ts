// @vitest-environment node
// The first kind of link, /invite/<code>, still works for one release: it sends the visitor on to /invite#<code>, where the code
// is redeemed like any secret. A path that holds no usable code goes to the plain invite page.
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: (to: string): never => {
    throw new Error(`redirect:${to}`);
  },
}));

import InviteLegacyPage from "@/site/pages/InviteLegacyPage";

const go = (lang: "en" | "sv", code: string) => InviteLegacyPage({ lang, params: Promise.resolve({ code }) }).catch((e: Error) => e.message);

describe("the old invite link", () => {
  it("moves the code to the fragment, in each language", async () => {
    expect(await go("en", "abc123xyz9")).toBe("redirect:/en/invite#abc123xyz9");
    expect(await go("sv", "abc123xyz9")).toBe("redirect:/invite#abc123xyz9");
  });

  it.each(["x", "has space", "a".repeat(80), "bad!code", "%2e%2e"])("sends %j to the plain invite page and carries nothing", async (code) => {
    expect(await go("en", code)).toBe("redirect:/en/invite");
  });
});
