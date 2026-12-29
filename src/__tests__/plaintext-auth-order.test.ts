// @vitest-environment node
// With the encryption switch on, the plaintext write routes are closed (409), but a request with no session is told that
// first (401): nobody who has not signed in learns how the service is set.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({ getAcceptedUser: async () => ({ user: null, refusal: null }) }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import * as channelMessages from "@/app/api/servers/[id]/channels/[channelId]/messages/route";
import * as channelMessage from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/route";
import * as reactions from "@/app/api/servers/[id]/channels/[channelId]/messages/[messageId]/reactions/route";
import * as directMessages from "@/app/api/conversations/[id]/messages/route";
import * as directMessage from "@/app/api/conversations/[id]/messages/[messageId]/route";

beforeEach(() => vi.stubEnv("E2EE_ENABLED", "true"));
afterEach(() => vi.unstubAllEnvs());

const params = { id: "s1", channelId: "c1", messageId: "m1" };
const routes = [
  ["POST a channel message", channelMessages.POST, "POST"],
  ["PATCH a channel message", channelMessage.PATCH, "PATCH"],
  ["POST a reaction", reactions.POST, "POST"],
  ["POST a direct message", directMessages.POST, "POST"],
  ["PATCH a direct message", directMessage.PATCH, "PATCH"],
] as const;

describe("a plaintext write with no session", () => {
  it.each(routes)("%s answers 401, not 409", async (_, handler, method) => {
    const request = new NextRequest("http://localhost/api/x", {
      method,
      headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" },
      body: "{}",
    });
    const res = await handler(request, { params: Promise.resolve(params) });
    expect(res.status).toBe(401);
  });
});
