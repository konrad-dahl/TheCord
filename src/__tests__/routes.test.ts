// The language logic: langOf, otherLang, pathTo and the shape of routes.ts (docs/public-site-language.md).
import { describe, expect, it } from "vitest";
import { langOf, matchRoute, otherLang, pages, pathTo, routes, type RouteKey } from "@/site/routes";

describe("langOf", () => {
  it("reads English from /en and /en/...", () => {
    expect(langOf("/en")).toBe("en");
    expect(langOf("/en/servers")).toBe("en");
    expect(langOf("/en/invite/abc")).toBe("en");
  });
  it("reads every other address as Swedish", () => {
    expect(langOf("/")).toBe("sv");
    expect(langOf("/servers")).toBe("sv");
    expect(langOf("/invite/abc")).toBe("sv");
    expect(langOf("/english")).toBe("sv");
    expect(langOf("/enigma")).toBe("sv");
  });
});

describe("routes", () => {
  it("keeps English under /en and Swedish at the root, with no trailing slash", () => {
    for (const path of Object.values(routes.en)) expect(path === "/en" || path.startsWith("/en/")).toBe(true);
    for (const path of Object.values(routes.sv)) expect(path === "/" || !path.startsWith("/en")).toBe(true);
    for (const path of [...Object.values(routes.en), ...Object.values(routes.sv)]) expect(path === "/" || !path.endsWith("/")).toBe(true);
  });
  it("gives every language the same pages", () => {
    expect(Object.keys(routes.sv).sort()).toEqual(Object.keys(routes.en).sort());
  });
  it("keeps the addresses Swedish visitors and shared links already use", () => {
    expect(routes.sv.home).toBe("/");
    expect(routes.sv.servers).toBe("/servers");
    expect(routes.sv.server).toBe("/servers/[id]");
    expect(routes.sv.channel).toBe("/servers/[id]/[channelId]");
    expect(routes.sv.settings).toBe("/settings");
    // An invite's secret is in the fragment of /invite; the first kind of link, with the code in the path, is kept for one release
    expect(routes.sv.invite).toBe("/invite");
    expect(routes.sv.inviteLegacy).toBe("/invite/[code]");
  });
  it("puts a channel under its server in each language", () => {
    expect(routes.sv.channel).toBe(`${routes.sv.server}/[channelId]`);
    expect(routes.en.channel).toBe(`${routes.en.server}/[channelId]`);
  });
  it("gives About its own slug in each language and keeps it out of the sitemap list", () => {
    expect(routes.sv.about).toBe("/om");
    expect(routes.en.about).toBe("/en/about");
    for (const p of pages) expect([p.en, p.sv]).not.toContain(routes.en.about);
    for (const p of pages) expect([p.en, p.sv]).not.toContain(routes.sv.about);
  });
  it("gives the privacy policy and the terms an address of their own in each language and lists both", () => {
    expect(routes.sv.privacy).toBe("/integritet");
    expect(routes.en.privacy).toBe("/en/privacy");
    expect(routes.sv.terms).toBe("/villkor");
    expect(routes.en.terms).toBe("/en/terms");
    for (const key of ["privacy", "terms"] as const) {
      expect(pages).toContainEqual({ en: routes.en[key], sv: routes.sv[key] });
    }
  });
  it("gives the notice-and-action page an address of its own in each language and lists it", () => {
    expect(routes.sv.notice).toBe("/anmalan");
    expect(routes.en.notice).toBe("/en/notice");
    expect(pages).toContainEqual({ en: "/en/notice", sv: "/anmalan" });
  });
  it("gives the guidelines, the report page and the accessibility statement an address of their own in each language and lists them", () => {
    expect(routes.sv.guidelines).toBe("/riktlinjer");
    expect(routes.en.guidelines).toBe("/en/guidelines");
    expect(routes.sv.report).toBe("/rapportera");
    expect(routes.en.report).toBe("/en/report");
    expect(routes.sv.accessibility).toBe("/tillganglighet");
    expect(routes.en.accessibility).toBe("/en/accessibility");
    for (const key of ["guidelines", "report", "accessibility"] as const) {
      expect(pages).toContainEqual({ en: routes.en[key], sv: routes.sv[key] });
    }
  });
  it("gives the direct messages an address of their own in each language, the conversation under the list", () => {
    expect(routes.sv.messages).toBe("/meddelanden");
    expect(routes.en.messages).toBe("/en/messages");
    expect(routes.sv.conversation).toBe(`${routes.sv.messages}/[id]`);
    expect(routes.en.conversation).toBe(`${routes.en.messages}/[id]`);
  });
  it("keeps the direct messages out of the sitemap list: they sit behind the sign-in", () => {
    for (const p of pages) for (const path of [p.en, p.sv]) expect(path).not.toMatch(/meddelanden|messages/);
  });
  it("lists only addresses that exist in routes", () => {
    const all = new Set<string>([...Object.values(routes.en), ...Object.values(routes.sv)]);
    for (const p of pages) for (const path of [p.en, p.sv]) expect(all.has(path as string)).toBe(true);
  });
});

describe("pathTo", () => {
  it("builds a static page in each language", () => {
    expect(pathTo("sv", "home")).toBe("/");
    expect(pathTo("en", "home")).toBe("/en");
    expect(pathTo("en", "settings")).toBe("/en/settings");
  });
  it("fills the dynamic segments", () => {
    expect(pathTo("sv", "server", { id: "abc123" })).toBe("/servers/abc123");
    expect(pathTo("en", "server", { id: "abc123" })).toBe("/en/servers/abc123");
    expect(pathTo("sv", "channel", { id: "abc123", channelId: "c-9" })).toBe("/servers/abc123/c-9");
    expect(pathTo("en", "channel", { id: "abc123", channelId: "c-9" })).toBe("/en/servers/abc123/c-9");
    expect(pathTo("sv", "conversation", { id: "d-1" })).toBe("/meddelanden/d-1");
    expect(pathTo("en", "conversation", { id: "d-1" })).toBe("/en/messages/d-1");
    expect(pathTo("sv", "messages")).toBe("/meddelanden");
    expect(pathTo("en", "messages")).toBe("/en/messages");
    expect(pathTo("sv", "inviteLegacy", { code: "x_Y-9" })).toBe("/invite/x_Y-9");
    expect(pathTo("en", "inviteLegacy", { code: "x_Y-9" })).toBe("/en/invite/x_Y-9");
    expect(pathTo("sv", "invite")).toBe("/invite");
    expect(pathTo("en", "invite")).toBe("/en/invite");
  });
  it("encodes a value that is not URL safe", () => {
    expect(pathTo("sv", "server", { id: "a b/c" })).toBe("/servers/a%20b%2Fc");
    expect(pathTo("en", "channel", { id: "s", channelId: "a/b" })).toBe("/en/servers/s/a%2Fb");
  });
});

describe("the new public pages", () => {
  it("are built by pathTo and found again by matchRoute and otherLang in both languages", () => {
    for (const key of ["guidelines", "report", "accessibility"] as const) {
      expect(pathTo("sv", key)).toBe(routes.sv[key]);
      expect(pathTo("en", key)).toBe(routes.en[key]);
      expect(matchRoute("sv", routes.sv[key])).toEqual({ key, params: {} });
      expect(matchRoute("en", routes.en[key])).toEqual({ key, params: {} });
      expect(langOf(routes.sv[key])).toBe("sv");
      expect(langOf(routes.en[key])).toBe("en");
      expect(otherLang("sv", routes.sv[key])).toBe(routes.en[key]);
      expect(otherLang("en", routes.en[key])).toBe(routes.sv[key]);
    }
  });
});

describe("matchRoute", () => {
  it("finds the page of an address and its dynamic values", () => {
    expect(matchRoute("sv", "/servers/abc")).toEqual({ key: "server", params: { id: "abc" } });
    expect(matchRoute("sv", "/servers/abc/c1")).toEqual({ key: "channel", params: { id: "abc", channelId: "c1" } });
    expect(matchRoute("en", "/en/servers/abc/c1")).toEqual({ key: "channel", params: { id: "abc", channelId: "c1" } });
    expect(matchRoute("en", "/en/invite/abc")).toEqual({ key: "inviteLegacy", params: { code: "abc" } });
    expect(matchRoute("en", "/en/invite")).toEqual({ key: "invite", params: {} });
    expect(matchRoute("sv", "/")?.key).toBe("home");
    expect(matchRoute("en", "/en")?.key).toBe("home");
  });
  it("finds nothing for an address that is not a page", () => {
    expect(matchRoute("sv", "/nope")).toBeNull();
    expect(matchRoute("sv", "/servers/")).toBeNull();
    expect(matchRoute("sv", "/servers/a/b/c")).toBeNull();
    expect(matchRoute("sv", "/servers/a/")).toBeNull();
    expect(matchRoute("en", "/en/servers/a/b/c")).toBeNull();
    expect(matchRoute("en", "/servers")).toBeNull();
  });
});

describe("otherLang", () => {
  const sample: Record<RouteKey, Record<string, string> | undefined> = {
    home: undefined,
    about: undefined,
    servers: undefined,
    server: { id: "s1" },
    serverSettings: { id: "s1" },
    serverReports: { id: "s1" },
    channel: { id: "s1", channelId: "c1" },
    messages: undefined,
    conversation: { id: "d1" },
    settings: undefined,
    siteReports: undefined,
    invite: undefined,
    inviteLegacy: { code: "c1" },
    demo: undefined,
    privacy: undefined,
    terms: undefined,
    guidelines: undefined,
    report: undefined,
    accessibility: undefined,
    notice: undefined,
    codeCheck: undefined,
    licences: undefined,
  };
  const at = (lang: "en" | "sv", key: RouteKey) =>
    (pathTo as (l: "en" | "sv", k: RouteKey, p?: Record<string, string>) => string)(lang, key, sample[key]);

  it("leads every page to its counterpart and back", () => {
    for (const key of Object.keys(routes.en) as RouteKey[]) {
      expect(otherLang("en", at("en", key))).toBe(at("sv", key));
      expect(otherLang("sv", at("sv", key))).toBe(at("en", key));
    }
  });
  it("keeps a server and an invite code when the language changes", () => {
    expect(otherLang("sv", "/servers/cmabc123")).toBe("/en/servers/cmabc123");
    expect(otherLang("en", "/en/invite/Zq_-1")).toBe("/invite/Zq_-1");
  });
  it("keeps a conversation when the language changes", () => {
    expect(otherLang("sv", "/meddelanden/d1")).toBe("/en/messages/d1");
    expect(otherLang("en", "/en/messages/d1")).toBe("/meddelanden/d1");
    expect(otherLang("sv", "/meddelanden")).toBe("/en/messages");
    expect(otherLang("en", "/en/messages")).toBe("/meddelanden");
  });
  it("keeps a channel when the language changes", () => {
    expect(otherLang("sv", "/servers/s1/c1")).toBe("/en/servers/s1/c1");
    expect(otherLang("en", "/en/servers/s1/c1")).toBe("/servers/s1/c1");
  });
  it("leads an address without a counterpart to the other language's home page", () => {
    expect(otherLang("en", "/en/unknown")).toBe(routes.sv.home);
    expect(otherLang("sv", "/okand")).toBe(routes.en.home);
  });
  it("matches exactly: a query string does not survive the switch", () => {
    expect(otherLang("en", "/en/settings?x=1")).toBe(routes.sv.home);
  });
});
