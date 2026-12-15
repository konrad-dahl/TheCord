// The limiter's own rules, without a route: a rule counts calls in a window and says when the next one is let in, each
// person and each kind of call counts apart, and a stream past the most a person may hold closes their oldest.
import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_STREAMS_PER_SERVER,
  MAX_STREAMS_TOTAL,
  MESSAGE_RATE,
  registerStream,
  resetLimits,
  takeRate,
  tooManyRequests,
} from "@/lib/limits";

beforeEach(() => resetLimits());

describe("takeRate", () => {
  const rule = { max: 3, windowMs: 1000 };

  it("lets `max` calls through in a window and refuses the next with the time left", () => {
    for (let i = 0; i < 3; i++) expect(takeRate("t", "a", rule, 100 + i)).toEqual({ ok: true });
    expect(takeRate("t", "a", rule, 500)).toEqual({ ok: false, retryAfterMs: 600 });
  });

  it("lets the person in again as the oldest call leaves the window, and does not count a refused call", () => {
    for (let i = 0; i < 3; i++) takeRate("t", "a", rule, 0);
    expect(takeRate("t", "a", rule, 999).ok).toBe(false);
    expect(takeRate("t", "a", rule, 1000).ok).toBe(true);
  });

  it("counts each person and each kind of call apart", () => {
    for (let i = 0; i < 3; i++) takeRate("t", "a", rule, 0);
    expect(takeRate("t", "b", rule, 0).ok).toBe(true);
    expect(takeRate("other", "a", rule, 0).ok).toBe(true);
  });

  it("lets a person who types at a normal pace through: a message every second for a minute", () => {
    for (let s = 0; s < 60; s++) expect(takeRate("message", "a", MESSAGE_RATE, s * 1000).ok).toBe(true);
  });
});

describe("tooManyRequests", () => {
  it("answers 429 with Retry-After in whole seconds, at least one, and a JSON error", async () => {
    const res = tooManyRequests(1200);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("2");
    expect(await res.json()).toMatchObject({ error: expect.any(String), retryAfter: 2 });
    expect(tooManyRequests(1).headers.get("Retry-After")).toBe("1");
  });
});

describe("registerStream", () => {
  it("closes the oldest stream to a server when the person opens one past the most", () => {
    const closed: number[] = [];
    for (let i = 0; i <= MAX_STREAMS_PER_SERVER; i++) registerStream("a", "s1", () => closed.push(i));
    expect(closed).toEqual([0]);
  });

  it("counts a server's streams apart from another's, and each person apart", () => {
    const closed: string[] = [];
    for (let i = 0; i < MAX_STREAMS_PER_SERVER; i++) {
      registerStream("a", "s1", () => closed.push("a1"));
      registerStream("a", "s2", () => closed.push("a2"));
      registerStream("b", "s1", () => closed.push("b1"));
    }
    expect(closed).toEqual([]);
  });

  it("closes the oldest of all when the person is past the total", () => {
    const closed: number[] = [];
    for (let i = 0; i <= MAX_STREAMS_TOTAL; i++) registerStream("a", `s${i}`, () => closed.push(i));
    expect(closed).toEqual([0]);
  });

  it("forgets a stream that closed by itself, so it no longer counts", () => {
    const closed: number[] = [];
    const forgets = Array.from({ length: MAX_STREAMS_PER_SERVER }, (_, i) => registerStream("a", "s1", () => closed.push(i)));
    forgets[0]();
    forgets[0]();
    registerStream("a", "s1", () => closed.push(99));
    expect(closed).toEqual([]);
  });
});

describe("the answers", () => {
  it("each has a Swedish text, so the page shows it in its language", async () => {
    const { translateError } = await import("@/i18n/dictionary");
    const { TOO_MANY_CHANNELS, TOO_MANY_REQUESTS, TOO_MANY_SERVERS } = await import("@/lib/limits");
    for (const message of [TOO_MANY_REQUESTS, TOO_MANY_SERVERS, TOO_MANY_CHANNELS]) expect(translateError("sv", message)).not.toBe(message);
  });
});
