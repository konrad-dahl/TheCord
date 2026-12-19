// The channel page with the encryption switch off and on: off, it draws the plaintext workspace and mounts nothing of the device (no
// E2eeProvider, so no worker, no database, no request of /api/e2ee) and counts what is unread from the server's rows as before; on, it
// draws the encrypted workspace under the provider for this person's profile and starts with nothing unread, since what is unread is
// counted on the device. The server component is called as the framework calls it and the element tree it returns is read.
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EncryptedServerWorkspace from "@/components/chat/EncryptedServerWorkspace";
import ServerWorkspace from "@/components/chat/ServerWorkspace";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import ServerChatPage from "@/site/pages/ServerChatPage";

const user = { id: "u-anna", name: "Anna", email: "anna@example.test", termsVersion: "x", avatarId: null };
const channel = { id: "c1", serverId: "s1", name: "general", position: 0, topic: null, isPrivate: false, kind: "TEXT", createdAt: new Date("2026-12-14T09:00:00Z") };
const unreadCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); }, redirect: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthenticatedUser: async () => user, redirectToSignIn: vi.fn() }));
vi.mock("@/site/pages/SecondFactorBarrier", () => ({ secondFactorBarrier: async () => null }));
vi.mock("@/lib/terms", () => ({ hasAcceptedTerms: () => true }));
vi.mock("@/lib/rbac", () => ({ getServerMember: async () => ({ id: "m1", role: "OWNER" }), canGenerateInvite: async () => false }));
vi.mock("@/lib/moderation-db", () => ({ getBan: async () => null, getActiveTimeout: async () => null, toTimeoutWire: () => null }));
vi.mock("@/lib/channel-access", () => ({ listReadableChannels: async () => [channel] }));
vi.mock("@/lib/blocks", () => ({ blockedIdsOf: async () => [] }));
vi.mock("@/lib/reports", () => ({ openReportCount: async () => 0 }));
vi.mock("@/lib/voice/config", () => ({ readVoiceConfig: () => null }));
vi.mock("@/lib/unread", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/unread")>()),
  unreadByChannel: async () => {
    unreadCalls.count++;
    return new Map([["c1", { unread: true, mentions: 2 }]]);
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    server: { findUnique: async () => ({ id: "s1", name: "Crew", description: null, iconId: null, isRestricted: false, members: [{ id: "m1", userId: user.id, role: "OWNER", createdAt: new Date(), user }], invites: [] }) },
    member: { findMany: async () => [{ id: "m1", userId: user.id, serverId: "s1", role: "OWNER", createdAt: new Date(), reads: [], notifications: [], server: { name: "Crew", iconId: null, channels: [] } }] },
    timeout: { findMany: async () => [] },
  },
}));

/** Every element in a tree of elements, depth first. */
function elements(node: ReactNode, found: ReactElement<Record<string, unknown>>[] = []) {
  if (Array.isArray(node)) node.forEach((n) => elements(n, found));
  else if (node && typeof node === "object" && "type" in node) {
    const element = node as ReactElement<{ children?: ReactNode }>;
    found.push(element as ReactElement<Record<string, unknown>>);
    elements(element.props.children, found);
  }
  return found;
}

const render = async (lang: "en" | "sv" = "en") => elements((await ServerChatPage({ lang, params: Promise.resolve({ id: "s1", channelId: "c1" }) })) as ReactNode);

describe("the channel page and the encryption switch", () => {
  beforeEach(() => {
    unreadCalls.count = 0;
    vi.unstubAllEnvs();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("with the switch off draws the plaintext workspace, mounts no device and reads what is unread from the server", async () => {
    vi.stubEnv("E2EE_ENABLED", "false");
    const found = await render();
    const types = found.map((e) => e.type);
    expect(types).toContain(ServerWorkspace);
    expect(types).not.toContain(EncryptedServerWorkspace);
    expect(types).not.toContain(E2eeProvider);
    const workspace = found.find((e) => e.type === ServerWorkspace)!;
    expect(workspace.props.initialUnread).toEqual({ c1: { unread: true, mentions: 2 } });
    expect(workspace.props).not.toHaveProperty("sealed");
    expect(unreadCalls.count).toBe(1);
  });

  it("with the switch unset is the same", async () => {
    vi.stubEnv("E2EE_ENABLED", "");
    const types = (await render("sv")).map((e) => e.type);
    expect(types).toContain(ServerWorkspace);
    expect(types).not.toContain(E2eeProvider);
  });

  it("with the switch on draws the encrypted workspace under the device's provider for this person, with nothing counted by the server", async () => {
    vi.stubEnv("E2EE_ENABLED", "true");
    const found = await render();
    const types = found.map((e) => e.type);
    expect(types).toContain(EncryptedServerWorkspace);
    expect(types).toContain(E2eeProvider);
    expect(types).not.toContain(ServerWorkspace);
    expect(found.find((e) => e.type === E2eeProvider)!.props).toMatchObject({ enabled: true, profile: user.id });
    const workspace = found.find((e) => e.type === EncryptedServerWorkspace)!;
    expect(workspace.props.initialUnread).toEqual({ c1: { unread: false, mentions: 0 } });
    expect(workspace.props.otherMentions).toBe(0);
    expect(unreadCalls.count).toBe(0);
  });
});
