// The chat client (src/chat-client) drawing every chat screen from the endpoints under /api/chat, with fetch mocked: the servers list, a
// server's channel, the direct messages, and the states a Next page made with notFound(), redirect() and redirectToSignIn(): the
// missing page, no access, banned, the terms and the second-factor check. The workspaces (live streams and the message lists) are stubs
// that show the props they were given; everything else is the real component. The old pages' own tests are untouched.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatClient, signInAddress } from "../chat-client/app";
import { navigate } from "../chat-client/shims/location";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import BannedNotice from "@/site/pages/BannedNotice";
import NotFound from "@/site/NotFound";
import TermsGate from "@/site/pages/TermsGate";
import { E2EE_TERMS_VERSION, TERMS_VERSION } from "@/lib/terms";
import { CHAT_KEYS } from "@/lib/chat-origin";
import { screenOf } from "../chat-client/data";
import { matchRoute, pathTo, routes } from "@/site/routes";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The three modules of Next the components import are the chat client's own in its bundle (scripts/build-chat-client.mjs aliases them)
vi.mock("next/navigation", async () => await import("../chat-client/shims/navigation"));
vi.mock("next/link", async () => await import("../chat-client/shims/link"));
vi.mock("next/dynamic", async () => await import("../chat-client/shims/dynamic"));
vi.mock("@/components/chat/Panels", () => ({
  PanelTrack: ({ children, initial }: { children: React.ReactNode; initial?: string }) => <div data-testid="track" data-initial={initial}>{children}</div>,
  Panel: ({ children, name }: { children: React.ReactNode; name: string }) => <section data-panel={name}>{children}</section>,
  usePanels: () => ({ show: () => {}, panel: "chat" }),
}));
vi.mock("@/components/chat/ServerWorkspace", () => ({
  default: (props: Record<string, unknown>) => (
    <div data-testid="server-workspace" data-channel={String(props.channelId)} data-unread={JSON.stringify(props.initialUnread)} data-message={String(props.initialMessageId)}>
      {props.header as React.ReactNode}
      {props.rail as React.ReactNode}
    </div>
  ),
}));
vi.mock("@/components/chat/EncryptedServerWorkspace", () => ({
  default: (props: Record<string, unknown>) => (
    <div data-testid="encrypted-server-workspace" data-channel={String(props.channelId)} data-sealed={String(props.serverNameSealed)}>
      {props.header as React.ReactNode}
    </div>
  ),
}));
vi.mock("@/components/direct/DirectWorkspace", () => ({
  default: (props: { active: { id: string } | null; initialConversations: unknown[] }) => (
    <div data-testid="direct-workspace" data-active={props.active?.id ?? ""} data-count={props.initialConversations.length} />
  ),
}));
vi.mock("@/components/direct/EncryptedDirectWorkspace", () => ({
  default: (props: { active: { id: string } | null }) => <div data-testid="encrypted-direct-workspace" data-active={props.active?.id ?? ""} />,
}));
vi.mock("@/components/e2ee/E2eeProvider", () => ({
  useE2ee: () => null,
  default: ({ profile, open, children }: { profile: string; open?: () => Promise<unknown>; children: React.ReactNode }) => {
    void open?.();
    return <div data-testid="e2ee-provider" data-profile={profile}>{children}</div>;
  },
}));
vi.mock("@/components/notifications/NotificationBridge", () => ({ default: () => null }));
vi.mock("@/components/auth/ReverificationHost", () => ({ default: () => <div data-testid="reverification" /> }));
vi.mock("@/components/auth/SignOutButton", () => ({ default: () => <button type="button">sign-out</button> }));
vi.mock("@/components/chat/BuildGuard", () => ({ default: () => null }));

const viewer = { id: "u-anna", name: "Anna", avatarId: null };
const me = (over: Record<string, unknown> = {}) => ({
  user: { ...viewer, email: "anna@example.test" },
  secondFactor: { step: "ok", impersonated: false, wayInJustRan: false },
  terms: { accepted: true, acceptedVersion: TERMS_VERSION, currentVersion: TERMS_VERSION },
  unreadTotal: 2,
  factors: { totp: true, passkeys: 1, backupCodesLeft: 3 },
  mainOrigin: "https://main.example.test",
  ...over,
});
const channel = { id: "c1", serverId: "s1", name: "general", position: 0, topic: null, isPrivate: false, kind: "TEXT", createdAt: "2026-12-14T09:00:00.000Z" };
const serverOk = (over: Record<string, unknown> = {}) => ({
  kind: "ok",
  encrypted: false,
  serverId: "s1",
  channelId: "c1",
  server: { id: "s1", name: "Crew", nameSealed: null, description: "A crew", iconId: null, isRestricted: false, legacyFrozen: false },
  viewer,
  member: { id: "m1", role: "OWNER" },
  channels: [channel],
  members: [{ id: "m1", role: "OWNER", userId: viewer.id, serverId: "s1", createdAt: "2026-12-14T09:00:00.000Z", user: viewer }],
  unread: { c1: { unread: true, mentions: 2 } },
  notifications: { level: "ALL" },
  otherMentions: 0,
  rail: [{ id: "s1", name: "Crew", iconId: null, unread: false, mentions: 0 }],
  invite: null,
  moderates: true,
  openReports: 0,
  timeouts: {},
  ownTimeout: null,
  blockedIds: [],
  linkedMessageId: null,
  voiceAvailable: false,
  ...over,
});
const messagesOk = (over: Record<string, unknown> = {}) => ({
  kind: "ok",
  encrypted: false,
  viewer,
  conversations: [{ id: "d1" }],
  active: null,
  blockedIds: [],
  rail: [],
  now: "2026-12-21T10:00:00.000Z",
  ...over,
});
const serversOk = { kind: "ok", firstName: "Anna", servers: [{ id: "s1", name: "Crew", isRestricted: false, memberCount: 3, role: "OWNER", unread: false, mentions: 0, last: null }] };

type Answer = { status?: number; body?: unknown };
let answers: Record<string, Answer | (() => Answer)>;
let fetched: string[];
const assign = vi.fn<(href: string) => void>();
const openE2ee = vi.fn(async () => ({ open: vi.fn(async () => ({})) }) as never);

let host: HTMLDivElement;
let root: Root;

async function settle() {
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

/** Opens the client at an address, as the browser does when it loads the shell for it. */
async function open(path: string) {
  act(() => navigate(path, "replace"));
  act(() => root.render(<ChatClient openE2ee={openE2ee} assign={assign} />));
  await settle();
}
const text = () => host.textContent ?? "";
const byId = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const t = (lang: Lang) => dictionary[lang];

beforeEach(() => {
  window.scrollTo = vi.fn();
  vi.stubGlobal("EventSource", class { static CLOSED = 2; readyState = 0; close() {} addEventListener() {} });
  fetched = [];
  answers = { "/api/chat/me": { body: me() } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      fetched.push(url);
      const hit = answers[url];
      const answer = (typeof hit === "function" ? hit() : hit) ?? { status: 404, body: { error: "unmocked" } };
      const status = answer.status ?? 200;
      return { ok: status >= 200 && status < 300, status, json: async () => answer.body };
    }),
  );
  assign.mockReset();
  openE2ee.mockClear();
  vi.unstubAllEnvs();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("the servers list", () => {
  it.each(["sv", "en"] as const)("is drawn from /api/chat/servers in %s, with the frame of the signed-in person", async (lang) => {
    answers[`/api/chat/servers?lang=${lang}`] = { body: serversOk };
    await open(lang === "en" ? "/en/servers" : "/servers");
    expect(fetched).toContain(`/api/chat/servers?lang=${lang}`);
    expect(fetched).toContain("/api/chat/me");
    expect(text()).toContain("Crew");
    expect(host.querySelector("header.header")).toBeTruthy();
    expect(host.querySelector("main.layout-main .page")).toBeTruthy();
    // the picture leads to the account page on the main origin, as the chat origin's header does
    expect(host.querySelector<HTMLAnchorElement>("a.header-profile")?.href).toBe(`https://main.example.test${lang === "en" ? "/en/settings" : "/settings"}`);
    expect(host.querySelector(".header-nav-link[aria-current]")?.textContent).toContain(t(lang).header.servers);
    // the live connection's count, from /api/chat/me
    expect(host.querySelector(".header-nav-count")?.textContent).toBe("2");
  });

  it("sets the html language and the title from script, and follows the address to the other language", async () => {
    answers["/api/chat/servers?lang=en"] = { body: serversOk };
    answers["/api/chat/servers?lang=sv"] = { body: serversOk };
    await open("/en/servers");
    expect(document.documentElement.lang).toBe("en");
    expect(document.title).toBe("TheCord");
    act(() => navigate("/servers"));
    await settle();
    expect(document.documentElement.lang).toBe("sv");
    expect(host.querySelector<HTMLAnchorElement>("a.header-lang")?.getAttribute("href")).toBe("/en/servers");
  });
});

describe("a server's channel", () => {
  it("reads the channel's endpoint and draws the plaintext workspace with what the server counted, with the switch off", async () => {
    answers["/api/chat/servers/s1/channels/c1?lang=en"] = { body: serverOk() };
    await open("/en/servers/s1/c1");
    const workspace = byId("server-workspace")!;
    expect(workspace.dataset.channel).toBe("c1");
    expect(JSON.parse(workspace.dataset.unread!)).toEqual({ c1: { unread: true, mentions: 2 } });
    expect(byId("encrypted-server-workspace")).toBeNull();
    expect(byId("e2ee-provider")).toBeNull();
    expect(openE2ee).not.toHaveBeenCalled();
    expect(host.querySelector("h1.server-info-title")?.textContent).toBe("Crew");
    expect(host.querySelector(".role-label")?.textContent).toBe(t("en").common.roles.OWNER);
    expect(host.querySelector('[data-panel="members"]')).toBeTruthy();
  });

  it("with the switch on draws the encrypted workspace under the provider for this person and opens the device through the loader", async () => {
    answers["/api/chat/servers/s1/channels/c1?lang=sv"] = { body: serverOk({ encrypted: true, unread: { c1: { unread: false, mentions: 0 } } }) };
    await open("/servers/s1/c1");
    expect(byId("encrypted-server-workspace")!.dataset.channel).toBe("c1");
    expect(byId("e2ee-provider")!.dataset.profile).toBe(viewer.id);
    expect(byId("server-workspace")).toBeNull();
    expect(openE2ee).toHaveBeenCalledTimes(1);
  });

  it("draws a sealed server's name from the device: never the row's id", async () => {
    const rowId = "5e5e5e5e-5555-4555-8555-555555555555";
    answers["/api/chat/servers/s1/channels/c1?lang=en"] = {
      body: serverOk({ encrypted: true, server: { id: "s1", name: rowId, nameSealed: "c2VhbGVk", description: null, iconId: null, isRestricted: false, legacyFrozen: false } }),
    };
    await open("/en/servers/s1/c1");
    expect(byId("encrypted-server-workspace")!.dataset.sealed).toBe("c2VhbGVk");
    expect(host.innerHTML).not.toContain(rowId);
  });

  it("passes the message ?m= names on to the endpoint and to the workspace", async () => {
    answers["/api/chat/servers/s1/channels/c1?lang=en&m=msg_9"] = { body: serverOk({ linkedMessageId: "msg_9" }) };
    await open("/en/servers/s1/c1?m=msg_9");
    expect(fetched).toContain("/api/chat/servers/s1/channels/c1?lang=en&m=msg_9");
    expect(byId("server-workspace")!.dataset.message).toBe("msg_9");
  });

  it("follows a server's own address to its first channel when the answer is kind redirect", async () => {
    answers["/api/chat/servers/s1?lang=en"] = { body: { kind: "redirect", target: "/en/servers/s1/c1" } };
    answers["/api/chat/servers/s1/channels/c1?lang=en"] = { body: serverOk() };
    await open("/en/servers/s1");
    expect(window.location.pathname).toBe("/en/servers/s1/c1");
    expect(byId("server-workspace")!.dataset.channel).toBe("c1");
  });

  it("keeps the workspace on show while the next channel's answer is read, and draws that one when it arrives", async () => {
    answers["/api/chat/servers/s1/channels/c1?lang=en"] = { body: serverOk() };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const second = serverOk({ channelId: "c2" });
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      fetched.push(url);
      if (url === "/api/chat/servers/s1/channels/c2?lang=en") await gate;
      const body = url === "/api/chat/me" ? me() : url.includes("/c2") ? second : serverOk();
      return { ok: true, status: 200, json: async () => body } as Response;
    });
    await open("/en/servers/s1/c1");
    act(() => navigate("/en/servers/s1/c2"));
    await settle();
    expect(byId("server-workspace")!.dataset.channel).toBe("c1");
    release();
    await settle();
    expect(byId("server-workspace")!.dataset.channel).toBe("c2");
  });

  it("is the missing page for a channel the person does not read (a private one), as notFound() was", async () => {
    answers["/api/chat/servers/s1/channels/secret?lang=en"] = { body: { kind: "notFound", what: "channel" } };
    await open("/en/servers/s1/secret");
    expect(text()).toContain(dictionary.en.notFound.title);
    const old = renderToStaticMarkup(<I18nProvider lang="en"><NotFound only="en" /></I18nProvider>);
    expect(host.querySelector(".state-card")?.textContent).toBe(Object.assign(document.createElement("div"), { innerHTML: old }).textContent);
  });

  it("says a missing server is missing, and a server the person has no access to is not theirs", async () => {
    answers["/api/chat/servers/gone?lang=en"] = { body: { kind: "notFound", what: "server" } };
    await open("/en/servers/gone");
    expect(text()).toContain(dictionary.en.server.notFoundTitle);
    expect(host.querySelector<HTMLAnchorElement>(".state-card a.btn")?.getAttribute("href")).toBe("/en/servers");
    answers["/api/chat/servers/other?lang=sv"] = { body: { kind: "noAccess" } };
    await open("/servers/other");
    expect(text()).toContain(dictionary.sv.server.noAccessTitle);
    expect(text()).not.toContain(dictionary.sv.moderation.bannedTitle);
  });

  it.each(["en", "sv"] as const)("tells a banned person they are banned and why, in %s, as the page did", async (lang) => {
    answers[`/api/chat/servers/s1/channels/c1?lang=${lang}`] = { body: { kind: "banned", serverName: "Crew", nameSealed: false, reason: "Spamming the invite link" } };
    await open(lang === "en" ? "/en/servers/s1/c1" : "/servers/s1/c1");
    const d = dictionary[lang];
    expect(text()).toContain(d.moderation.bannedTitle);
    expect(text()).toContain("Spamming the invite link");
    expect(text()).toContain(d.moderation.bannedText("Crew").replace(/\s+/g, " "));
    expect(text()).not.toContain(d.server.noAccessTitle);
    const old = renderToStaticMarkup(<I18nProvider lang={lang}><BannedNotice lang={lang} serverName="Crew" reason="Spamming the invite link" /></I18nProvider>);
    expect(host.querySelector(".state-card")?.textContent).toBe(Object.assign(document.createElement("div"), { innerHTML: old }).textContent);
  });

  it("names a sealed server by the locked placeholder for a banned person: the row's id is never in the answer or on the page", async () => {
    answers["/api/chat/servers/s1/channels/c1?lang=en"] = { body: { kind: "banned", serverName: "", nameSealed: true, reason: "Rules" } };
    await open("/en/servers/s1/c1");
    expect(text()).toContain(dictionary.en.sealedChannels.serverNameLocked);
  });
});

describe("the direct messages", () => {
  it.each([
    ["/meddelanden", "/api/chat/conversations", "sv", ""],
    ["/en/messages/d1", "/api/chat/conversations/d1", "en", "d1"],
  ] as const)("%s reads %s and draws the plaintext workspace with the switch off", async (path, endpoint, lang, active) => {
    answers[endpoint] = { body: messagesOk({ active: active ? { id: active, other: viewer, canSend: true } : null }) };
    await open(path);
    expect(document.documentElement.lang).toBe(lang);
    const workspace = byId("direct-workspace")!;
    expect(workspace.dataset.active).toBe(active);
    expect(workspace.dataset.count).toBe("1");
    // the list's own address opens on the drawer, a conversation's on the chat
    expect(byId("track")!.dataset.initial).toBe(active ? "chat" : "drawer");
    expect(byId("e2ee-provider")).toBeNull();
  });

  it("with the switch on draws the encrypted workspace under the device's provider", async () => {
    answers["/api/chat/conversations"] = { body: messagesOk({ encrypted: true }) };
    await open("/meddelanden");
    expect(byId("encrypted-direct-workspace")).toBeTruthy();
    expect(byId("e2ee-provider")!.dataset.profile).toBe(viewer.id);
    expect(byId("direct-workspace")).toBeNull();
    expect(openE2ee).toHaveBeenCalledTimes(1);
  });

  it("is the missing page for a conversation that is not the person's own", async () => {
    answers["/api/chat/conversations/zz"] = { body: { kind: "notFound", what: "conversation" } };
    await open("/meddelanden/zz");
    expect(text()).toContain(dictionary.sv.notFound.title);
  });
});

const entry = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  action: "KICK",
  actor: { id: "u-anna", name: "Anna", avatarId: null },
  target: { id: "u-bob", name: "Bob", avatarId: null },
  reason: "Rude",
  durationSeconds: null,
  role: null,
  createdAt: "2026-12-15T12:00:00.000Z",
  ...over,
});
const settingsOk = (over: Record<string, unknown> = {}) => ({
  kind: "ok",
  serverId: "s1",
  viewerId: viewer.id,
  server: { name: "Crew", nameSealed: null, iconId: null, description: null, requireApproval: false },
  role: "MODERATOR",
  transferCandidates: [],
  pending: [],
  audit: { entries: [entry("e1")], nextBefore: "e1" },
  before: null,
  bans: [{ id: "b1", userId: "u-bob", user: { id: "u-bob", name: "Bob", avatarId: null }, reason: "Spam", createdAt: "2026-12-15T12:00:00.000Z", canUnban: true }],
  cutover: null,
  ...over,
});
const reportRow = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  reason: "SPAM",
  note: "A note",
  createdAt: "2026-12-15T12:00:00.000Z",
  handledAt: null,
  handledBy: null,
  reporter: "Gus",
  target: { id: "u-bob", name: "Bob", avatarId: null },
  text: "<b>buy now</b>",
  kind: "message",
  messageGone: false,
  ...over,
});
const reportsOk = (over: Record<string, unknown> = {}) => ({ kind: "ok", serverId: "s1", serverName: "Crew", showHandled: false, reports: [reportRow("r1")], ...over });

describe("a server's settings", () => {
  it.each(["sv", "en"] as const)("is drawn from /api/chat/servers/[id]/settings in %s, with the log and the ban list", async (lang) => {
    answers["/api/chat/servers/s1/settings"] = { body: settingsOk() };
    await open(pathTo(lang, "serverSettings", { id: "s1" }));
    const d = dictionary[lang].serverSettings;
    expect(fetched).toContain("/api/chat/servers/s1/settings");
    expect(host.querySelector("header.header")).toBeTruthy();
    expect(host.querySelector(".page.server-settings")).toBeTruthy();
    expect(host.querySelector(".page-title")?.textContent).toBe(d.title);
    expect(host.querySelector(".eyebrow")?.textContent).toBe("Crew");
    expect(host.querySelector(".audit-badge")?.textContent).toBe(d.actions.KICK);
    expect(host.querySelector(".ban-name")?.textContent).toBe("Bob");
    expect(host.querySelector(".ban-reason")?.textContent).toBe("Spam");
    // a moderator is not offered the owner's forms
    expect(host.querySelector("#identity-heading")).toBeNull();
    expect(host.querySelector("#danger-heading")).toBeNull();
    expect(host.querySelector<HTMLAnchorElement>(".page-header a.btn")?.getAttribute("href")).toBe(pathTo(lang, "server", { id: "s1" }));
  });

  it("draws the owner's forms for an owner, and no lift of a ban the role does not outrank", async () => {
    answers["/api/chat/servers/s1/settings"] = {
      body: settingsOk({ role: "OWNER", bans: [{ id: "b1", userId: "u-bob", user: { id: "u-bob", name: "Bob", avatarId: null }, reason: "Spam", createdAt: "2026-12-15T12:00:00.000Z", canUnban: false }] }),
    };
    await open("/en/servers/s1/settings");
    expect(host.querySelector("#identity-heading")).toBeTruthy();
    expect(host.querySelector("#danger-heading")).toBeTruthy();
    expect(host.querySelector(".ban-item button")).toBeNull();
  });

  it("pages backwards with before: the older link carries the entry, and the address reads the page after it", async () => {
    answers["/api/chat/servers/s1/settings"] = { body: settingsOk() };
    answers["/api/chat/servers/s1/settings?before=e1"] = { body: settingsOk({ before: "e1", audit: { entries: [entry("e0", { action: "BAN" })], nextBefore: null } }) };
    await open("/en/servers/s1/settings");
    const older = host.querySelector<HTMLAnchorElement>(".audit-paging a")!;
    expect(older.getAttribute("href")).toBe("/en/servers/s1/settings?before=e1");
    expect(host.querySelector(".audit-paging a")?.textContent).toBe(dictionary.en.serverSettings.older);
    act(() => older.click());
    await settle();
    expect(fetched).toContain("/api/chat/servers/s1/settings?before=e1");
    expect(host.querySelector(".audit-badge")?.textContent).toBe(dictionary.en.serverSettings.actions.BAN);
    // the way back to the newest, and no older page
    const links = [...host.querySelectorAll<HTMLAnchorElement>(".audit-paging a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/en/servers/s1/settings"]);
    expect(links[0].textContent).toBe(dictionary.en.serverSettings.newest);
  });

  it("opens on a before in the address: the endpoint is asked for that page", async () => {
    answers["/api/chat/servers/s1/settings?before=e1"] = { body: settingsOk({ before: "e1", audit: { entries: [], nextBefore: null } }) };
    await open("/servers/s1/settings?before=e1");
    expect(fetched).toContain("/api/chat/servers/s1/settings?before=e1");
    expect(text()).toContain(dictionary.sv.serverSettings.empty);
  });

  it("opens the person's device for the owner's switch of a server that is not switched yet, with the profile of the person, and for nobody else", async () => {
    const cutover = (frozen: boolean) => ({ status: { enabledAt: null, frozen, purgedAt: null, backupsRollAt: null, backupsRolled: false }, legacy: { messages: 1, files: 0, fileBytes: 0, editTrails: 0, reactions: 0, reportCopies: 0 }, backupWindowDays: 7 });
    // A moderator has no switch, and a server that is already switched has no use for the device: neither opens it
    answers["/api/chat/servers/s1/settings"] = { body: settingsOk({ viewerId: viewer.id, role: "MODERATOR", cutover: null }) };
    await open("/en/servers/s1/settings");
    expect(openE2ee).not.toHaveBeenCalled();
    answers["/api/chat/servers/s2/settings"] = { body: settingsOk({ serverId: "s2", viewerId: viewer.id, role: "OWNER", cutover: cutover(true) }) };
    await open("/en/servers/s2/settings");
    expect(openE2ee).not.toHaveBeenCalled();
    // The owner of a server not yet switched: the same lazy loader the server's screen uses opens it
    answers["/api/chat/servers/s3/settings"] = { body: settingsOk({ serverId: "s3", viewerId: viewer.id, role: "OWNER", cutover: cutover(false) }) };
    await open("/en/servers/s3/settings");
    expect(openE2ee).toHaveBeenCalledTimes(1);
    expect(byId("e2ee-provider")?.dataset.profile).toBe(viewer.id);
  });

  it.each(["sv", "en"] as const)("a person who may not open it reads the settings' own no-access page in %s", async (lang) => {
    answers["/api/chat/servers/s1/settings"] = { body: { kind: "noAccess" } };
    await open(pathTo(lang, "serverSettings", { id: "s1" }));
    expect(text()).toContain(dictionary[lang].serverSettings.noAccessTitle);
    expect(host.querySelector(".page.server-settings")).toBeNull();
  });

  it("tells a banned person why, and says a missing server is missing", async () => {
    answers["/api/chat/servers/s1/settings"] = { body: { kind: "banned", serverName: "Crew", nameSealed: false, reason: "Rules" } };
    await open("/en/servers/s1/settings");
    expect(text()).toContain(dictionary.en.moderation.bannedTitle);
    expect(text()).toContain("Rules");
    answers["/api/chat/servers/s2/settings"] = { body: { kind: "notFound", what: "server" } };
    await open("/en/servers/s2/settings");
    expect(text()).toContain(dictionary.en.server.notFoundTitle);
  });

  it("goes round the way in for a 401, and draws the second-factor check and the terms in its place", async () => {
    answers["/api/chat/servers/s1/settings?before=e1"] = { status: 401, body: { error: "Unauthorized" } };
    await open("/en/servers/s1/settings?before=e1");
    expect(assign).toHaveBeenCalledWith("/chat-start?to=" + encodeURIComponent("/en/servers/s1/settings?before=e1"));
    answers["/api/chat/servers/s3/settings"] = { body: { kind: "termsNeeded", acceptedVersion: null, currentVersion: TERMS_VERSION } };
    await open("/en/servers/s3/settings");
    expect(host.querySelector(".page.server-settings")).toBeNull();
    expect(text()).toContain(dictionary.en.terms.title);
  });
});

describe("a server's reports", () => {
  it.each(["sv", "en"] as const)("draw the open queue from /api/chat/servers/[id]/reports in %s", async (lang) => {
    answers["/api/chat/servers/s1/reports"] = { body: reportsOk() };
    await open(pathTo(lang, "serverReports", { id: "s1" }));
    const d = dictionary[lang].safety;
    expect(fetched).toContain("/api/chat/servers/s1/reports");
    expect(host.querySelector(".page-title")?.textContent).toBe(d.reportsTitle);
    expect(host.querySelector("#reports-heading")?.textContent).toBe(d.tabOpen);
    expect(host.querySelector(".report-reason")?.textContent).toBe(d.reasons.SPAM);
    // the text is a text node, never markup
    expect(host.querySelector(".report-text-body")?.textContent).toBe("<b>buy now</b>");
    expect(host.querySelector(".report-text-body b")).toBeNull();
    expect(host.querySelector(".report-foot button")).toBeTruthy();
    const tabs = [...host.querySelectorAll<HTMLAnchorElement>(".report-tabs a")];
    expect(tabs.map((a) => a.getAttribute("href"))).toEqual([pathTo(lang, "serverReports", { id: "s1" }), `${pathTo(lang, "serverReports", { id: "s1" })}?show=handled`]);
    expect(tabs[0].getAttribute("aria-current")).toBe("page");
  });

  it("asks for the handled ones when show=handled is in the address, and the tab link moves between the two", async () => {
    answers["/api/chat/servers/s1/reports"] = { body: reportsOk() };
    answers["/api/chat/servers/s1/reports?show=handled"] = {
      body: reportsOk({ showHandled: true, reports: [reportRow("r2", { handledAt: "2026-12-16T08:00:00.000Z", handledBy: "Anna" })] }),
    };
    await open("/en/servers/s1/reports");
    act(() => host.querySelectorAll<HTMLAnchorElement>(".report-tabs a")[1].click());
    await settle();
    expect(fetched).toContain("/api/chat/servers/s1/reports?show=handled");
    expect(host.querySelector("#reports-heading")?.textContent).toBe(dictionary.en.safety.tabHandled);
    expect(host.querySelector(".report-handled")?.textContent).toContain(dictionary.en.safety.handledBy("Anna"));
    expect(host.querySelector(".report-foot button")).toBeNull();
    expect(host.querySelectorAll<HTMLAnchorElement>(".report-tabs a")[1].getAttribute("aria-current")).toBe("page");
    // a different value of show is the open queue, as the page reads it
    await open("/en/servers/s1/reports?show=other");
    expect(fetched.filter((url) => url.includes("show=other"))).toEqual([]);
  });

  it("says when a queue is empty", async () => {
    answers["/api/chat/servers/s1/reports?show=handled"] = { body: reportsOk({ showHandled: true, reports: [] }) };
    await open("/servers/s1/reports?show=handled");
    expect(text()).toContain(dictionary.sv.safety.handledEmpty);
  });

  it.each(["sv", "en"] as const)("a person who may not read it gets the queue's no-access page in %s, and a banned one reads why", async (lang) => {
    answers["/api/chat/servers/s1/reports"] = { body: { kind: "noAccess" } };
    await open(pathTo(lang, "serverReports", { id: "s1" }));
    expect(text()).toContain(dictionary[lang].safety.noAccessTitle);
    expect(text()).toContain(dictionary[lang].safety.noAccessText);
    expect(host.querySelector(".report-queue")).toBeNull();
    answers["/api/chat/servers/s2/reports"] = { body: { kind: "banned", serverName: "Crew", nameSealed: false, reason: "Rules" } };
    await open(pathTo(lang, "serverReports", { id: "s2" }));
    expect(text()).toContain(dictionary[lang].moderation.bannedTitle);
  });
});

describe("every address of the chat origin is a screen of the client", () => {
  it("has a screen for each key in CHAT_KEYS, in both languages: no chat address draws the missing page", () => {
    for (const lang of ["sv", "en"] as const) {
      for (const key of CHAT_KEYS) {
        const template = routes[lang][key as keyof (typeof routes)["sv"]] as string;
        const path = template.replace("[id]", "s1").replace("[channelId]", "c1");
        expect(matchRoute(lang, path)?.key, path).toBe(key);
        const screen = screenOf(path, "");
        expect(screen, path).not.toBeNull();
        expect(screen!.key).toBe(key);
        expect(screen!.url.startsWith("/api/chat/"), path).toBe(true);
      }
    }
  });
});

describe("an address that is none of the screens", () => {
  it.each([
    ["/en/servers/a/b/c", "en"],
    ["/nothing-here", "sv"],
  ] as const)("%s is the missing page in %s, and reads no screen", async (path, lang) => {
    await open(path);
    expect(text()).toContain(dictionary[lang].notFound.title);
    expect(fetched.filter((url) => url !== "/api/chat/me")).toEqual([]);
  });
});

describe("a visitor with no session", () => {
  it("is sent to /chat-start?to=<path> on a 401 from /api/chat/me, once, and nothing of the screen is drawn", async () => {
    answers["/api/chat/me"] = { status: 401, body: { error: "Unauthorized" } };
    answers["/api/chat/servers/s1/channels/c1?lang=en&m=a1"] = { status: 401, body: { error: "Unauthorized" } };
    await open("/en/servers/s1/c1?m=a1");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(`/chat-start?to=${encodeURIComponent("/en/servers/s1/c1?m=a1")}`);
    expect(assign.mock.calls[0][0]).toBe(signInAddress("/en/servers/s1/c1?m=a1"));
    expect(host.querySelector("header")).toBeNull();
  });

  it("is sent the same way when only the screen's endpoint answers 401", async () => {
    answers["/api/chat/conversations/d1"] = { status: 401, body: { error: "Unauthorized" } };
    await open("/meddelanden/d1");
    expect(assign).toHaveBeenCalledWith("/chat-start?to=%2Fmeddelanden%2Fd1");
  });
});

describe("a read that fails", () => {
  it("says so with a way to try again, and reads again on the button", async () => {
    answers["/api/chat/servers?lang=sv"] = { status: 500, body: { error: "Internal server error" } };
    vi.spyOn(console, "error").mockImplementation(() => {});
    await open("/servers");
    expect(text()).toContain(dictionary.sv.chatClient.failed);
    answers["/api/chat/servers?lang=sv"] = { body: serversOk };
    act(() => (host.querySelector(".state-card button") as HTMLButtonElement).click());
    await settle();
    expect(text()).toContain("Crew");
    expect(text()).not.toContain(dictionary.sv.chatClient.failed);
  });
});

describe("router.refresh()", () => {
  it("reads /api/chat/me and the screen again, and draws the new answers", async () => {
    answers["/api/chat/conversations"] = { body: messagesOk() };
    await open("/meddelanden");
    expect(byId("direct-workspace")!.dataset.count).toBe("1");
    const before = fetched.length;
    answers["/api/chat/conversations"] = { body: messagesOk({ conversations: [{ id: "d1" }, { id: "d2" }] }) };
    answers["/api/chat/me"] = { body: me({ user: { ...viewer, name: "Anna B", email: "anna@example.test" } }) };
    const { refreshPage } = await import("../chat-client/shims/location");
    act(() => refreshPage());
    await settle();
    expect(fetched.slice(before).sort()).toEqual(["/api/chat/conversations", "/api/chat/me"]);
    expect(byId("direct-workspace")!.dataset.count).toBe("2");
    expect(host.querySelector("a.header-profile")?.getAttribute("title")).toBe("Anna B");
  });

  it("is what the terms screen and the second-factor check call when they are done: the screen is read again and the page they came for shows", async () => {
    answers["/api/chat/servers?lang=sv"] = { body: { kind: "termsNeeded", acceptedVersion: null, currentVersion: TERMS_VERSION } };
    await open("/servers");
    expect(host.querySelector(".terms-gate")).toBeTruthy();
    answers["/api/chat/servers?lang=sv"] = { body: serversOk };
    const { refreshPage } = await import("../chat-client/shims/location");
    act(() => refreshPage());
    await settle();
    expect(host.querySelector(".terms-gate")).toBeNull();
    expect(text()).toContain("Crew");
  });

  it("keeps what is on show when the refresh fails", async () => {
    answers["/api/chat/servers?lang=en"] = { body: serversOk };
    await open("/en/servers");
    answers["/api/chat/servers?lang=en"] = { status: 503, body: {} };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { refreshPage } = await import("../chat-client/shims/location");
    act(() => refreshPage());
    await settle();
    expect(text()).toContain("Crew");
    expect(text()).not.toContain(dictionary.en.chatClient.failed);
  });
});

describe("the terms", () => {
  it.each(["sv", "en"] as const)("draws the terms screen in %s when the endpoint says termsNeeded, with the version it names", async (lang) => {
    const kind = { kind: "termsNeeded", acceptedVersion: null, currentVersion: E2EE_TERMS_VERSION };
    answers[`/api/chat/servers?lang=${lang}`] = { body: kind };
    answers["/api/chat/me"] = { body: me({ terms: { accepted: false, acceptedVersion: null, currentVersion: E2EE_TERMS_VERSION }, unreadTotal: null }) };
    await open(lang === "en" ? "/en/servers" : "/servers");
    const d = dictionary[lang].termsGate;
    expect(host.querySelector(".terms-gate h1")?.textContent).toBe(d.title);
    expect(text()).toContain(d.lead);
    expect(text()).toContain(d.version(E2EE_TERMS_VERSION));
    expect(host.querySelector(".terms-gate .sf-lead")?.textContent).toBe(d.lead);
    expect(host.querySelector('input[type="checkbox"]')).toBeTruthy();
    // the same words as the server's page, for the version the server names (the old page reads it from the process: the switch on here)
    vi.stubEnv("E2EE_ENABLED", "true");
    const old = renderToStaticMarkup(<I18nProvider lang={lang}><TermsGate lang={lang} acceptedVersion={null} /></I18nProvider>);
    expect(host.querySelector(".terms-gate")?.textContent).toBe(Object.assign(document.createElement("div"), { innerHTML: old }).textContent);
    // no data of the screen was asked for beyond the gate's own answer, and no live connection is opened for this person
    expect(byId("direct-workspace")).toBeNull();
  });

  it("says the terms have changed to a person who accepted an earlier version", async () => {
    answers["/api/chat/conversations"] = { body: { kind: "termsNeeded", acceptedVersion: "2026-12-01", currentVersion: TERMS_VERSION } };
    await open("/meddelanden");
    expect(host.querySelector(".terms-gate .sf-lead")?.textContent).toBe(dictionary.sv.termsGate.changed("2026-12-01"));
  });
});

describe("the second factor", () => {
  const needed = (over: Record<string, unknown> = {}) => ({ kind: "factorNeeded", step: "verify", impersonated: false, wayInJustRan: false, totp: true, passkeys: 1, ...over });
  const sessionMe = (step: "enrol" | "verify", over: Record<string, unknown> = {}) =>
    me({ secondFactor: { step, impersonated: false, wayInJustRan: false, ...over }, unreadTotal: null });

  it.each(["verify", "enrol"] as const)("a session at the step %s goes round the way in: /chat-start?to=<path>, once, and the check is not drawn", async (step) => {
    answers["/api/chat/servers/s1/channels/c1?lang=en"] = { body: needed({ step }) };
    answers["/api/chat/me"] = { body: sessionMe(step) };
    await open("/en/servers/s1/c1");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(`/chat-start?to=${encodeURIComponent("/en/servers/s1/c1")}`);
    expect(host.querySelector(".sf-card")).toBeNull();
    expect(byId("server-workspace")).toBeNull();
  });

  it("draws the check on this origin when the way in ran less than a minute ago (going round again would loop)", async () => {
    answers["/api/chat/servers?lang=en"] = { body: needed({ wayInJustRan: true }) };
    answers["/api/chat/me"] = { body: sessionMe("verify", { wayInJustRan: true }) };
    await open("/en/servers");
    expect(assign).not.toHaveBeenCalled();
    expect(host.querySelector(".sf-card")).toBeTruthy();
    expect(text()).toContain(dictionary.en.secondFactor.verifyTitle);
    // the person's frame is there, with no live connection and no ten-minute prompt for a session with no proof
    expect(host.querySelector("header.header")).toBeTruthy();
    expect(byId("reverification")).toBeNull();
  });

  it("draws the set-up for a person with no factor when the way in just ran", async () => {
    answers["/api/chat/meddelanden"] = undefined as never;
    answers["/api/chat/conversations"] = { body: needed({ step: "enrol", wayInJustRan: true, totp: false, passkeys: 0 }) };
    await open("/meddelanden");
    expect(assign).not.toHaveBeenCalled();
    expect(text()).toContain(dictionary.sv.secondFactor.enrolTitle);
  });

  it("draws the impersonation notice, never the way in: an impersonated session can never hold a proof", async () => {
    answers["/api/chat/servers?lang=sv"] = { body: needed({ impersonated: true }) };
    answers["/api/chat/me"] = { body: sessionMe("verify", { impersonated: true }) };
    await open("/servers");
    expect(assign).not.toHaveBeenCalled();
    expect(text()).toContain(dictionary.sv.secondFactor.verifyImpersonated);
  });

  it("mounts the ten-minute prompt for a session that holds a proof", async () => {
    answers["/api/chat/servers?lang=sv"] = { body: serversOk };
    await open("/servers");
    expect(byId("reverification")).toBeTruthy();
  });
});
