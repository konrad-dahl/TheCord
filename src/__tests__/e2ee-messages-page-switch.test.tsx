// The messages page with the encryption switch off and on: off, it says that there are no messages and mounts nothing of the device (no
// E2eeProvider, so no worker, no database, no request of /api/e2ee); on, it draws the encrypted workspace under the provider. The server
// component is called as the framework calls it and the element tree it returns is read.
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EncryptedDirectWorkspace from "@/components/direct/EncryptedDirectWorkspace";
import E2eeProvider from "@/components/e2ee/E2eeProvider";
import MessagesPage from "@/site/pages/MessagesPage";

const user = { id: "u-anna", name: "Anna", email: "anna@example.test", termsVersion: "x", avatarId: null };

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); }, redirect: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthenticatedUser: async () => user, redirectToSignIn: vi.fn() }));
vi.mock("@/site/pages/SecondFactorBarrier", () => ({ secondFactorBarrier: async () => null }));
vi.mock("@/lib/terms", () => ({ hasAcceptedTerms: () => true }));
vi.mock("@/lib/direct", () => ({
  findConversationFor: async () => null,
  listConversations: async () => [],
  mayMessage: async () => true,
  otherParticipantId: () => null,
}));
vi.mock("@/lib/blocks", () => ({ blockedIdsOf: async () => [] }));
vi.mock("@/lib/prisma", () => ({ prisma: { member: { findMany: async () => [] }, user: { findUnique: async () => null }, joinRequest: { count: async () => 0 } } }));

/** Every element type in a tree of elements, depth first. */
function types(node: ReactNode, found: unknown[] = []): unknown[] {
  if (Array.isArray(node)) node.forEach((n) => types(n, found));
  else if (node && typeof node === "object" && "type" in node) {
    const element = node as ReactElement<{ children?: ReactNode }>;
    found.push(element.type);
    types(element.props.children, found);
  }
  return found;
}

describe("the messages page and the encryption switch", () => {
  beforeEach(() => vi.unstubAllEnvs());
  afterEach(() => vi.unstubAllEnvs());

  it("with the switch off says so and mounts no device", async () => {
    vi.stubEnv("E2EE_ENABLED", "false");
    const page = await MessagesPage({ lang: "en" });
    const found = types(page);
    expect((page as ReactElement<Record<string, unknown>>).props).toHaveProperty("data-no-encryption");
    expect(found).not.toContain(EncryptedDirectWorkspace);
    expect(found).not.toContain(E2eeProvider);
  });

  it("with the switch unset is the same", async () => {
    vi.stubEnv("E2EE_ENABLED", "");
    const page = await MessagesPage({ lang: "sv" });
    const found = types(page);
    expect((page as ReactElement<Record<string, unknown>>).props).toHaveProperty("data-no-encryption");
    expect(found).not.toContain(EncryptedDirectWorkspace);
    expect(found).not.toContain(E2eeProvider);
  });

  it("with the switch on draws the encrypted workspace under the device's provider, for this person's profile", async () => {
    vi.stubEnv("E2EE_ENABLED", "true");
    const page = (await MessagesPage({ lang: "en" })) as ReactElement<{ children: ReactNode }>;
    const found = types(page);
    expect(found).toContain(EncryptedDirectWorkspace);
    expect(found).toContain(E2eeProvider);
    const provider = (function find(node: ReactNode): ReactElement<{ enabled: boolean; profile: string }> | null {
      if (Array.isArray(node)) return node.map(find).find(Boolean) ?? null;
      if (node && typeof node === "object" && "type" in node) {
        const element = node as ReactElement<{ children?: ReactNode; enabled: boolean; profile: string }>;
        return element.type === E2eeProvider ? element : find(element.props.children);
      }
      return null;
    })(page);
    expect(provider?.props).toMatchObject({ enabled: true, profile: user.id });
  });
});
