// A message sent too fast goes by itself after the wait the server asks for; every other refusal is the person's to hear at once.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, E2eeApi, type Fetch } from "@/lib/e2ee/api";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const stored = () => json(201, { id: "m1", seq: 4, epoch: 1, createdAt: "2026-12-31T18:00:00.000Z" });
const tooFast = (retryAfter: unknown, code?: string) => json(429, { error: "You are doing that too fast. Try again in a moment", retryAfter, ...(code ? { code } : {}) });
const message = { deviceId: "d1", epoch: 1, clientId: "c1", ciphertext: "AAAA" };

/** The routes answering one after another; the last answer goes on being given. */
function serving(...answers: (() => Response)[]) {
  const fetchFn = vi.fn<Fetch>(async () => (answers.length > 1 ? answers.shift()! : answers[0])());
  return { fetchFn, api: new E2eeApi(fetchFn) };
}

describe("a message sent too fast", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("waits as long as the server asks and goes again, the same message", async () => {
    const { fetchFn, api } = serving(() => tooFast(3), stored);
    const sent = api.postMessage("g1", message);
    await vi.advanceTimersByTimeAsync(2_900);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    await expect(sent).resolves.toMatchObject({ ok: true, seq: 4 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[1]).toEqual(fetchFn.mock.calls[0]);
  });

  it("is given up after two more tries, and the refusal reaches the caller", async () => {
    const { fetchFn, api } = serving(() => tooFast(1));
    const sent = api.postMessage("g1", message).catch((error) => error);
    await vi.advanceTimersByTimeAsync(10_000);
    const refused = await sent;
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ status: 429 });
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["a day that is used up", () => tooFast(5, "storage_budget")],
    ["a wait longer than a moment", () => tooFast(60)],
    ["a refusal that names no wait", () => tooFast(undefined)],
    ["any other refusal", () => json(403, { error: "timed_out", retryAfter: 1 })],
  ])("is not tried again on %s", async (_name, answer) => {
    const { fetchFn, api } = serving(answer);
    await expect(api.postMessage("g1", message)).rejects.toBeInstanceOf(ApiError);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
