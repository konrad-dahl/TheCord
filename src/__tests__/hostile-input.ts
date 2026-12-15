// What a person (or a script) can send that no route can store, shared by the tests that send it to every route.
import { expect } from "vitest";

/** A body that is not JSON at all, and an empty one. */
export const BROKEN_BODIES: [string, string][] = [
  ["invalid JSON", "{nope"],
  ["a truncated body", '{"content": "hi'],
  ["an empty body", ""],
];

/** A text Postgres refuses: a NUL byte (22021), and a lone surrogate, which is not UTF-8. */
export const UNSTORABLE_TEXTS: [string, string][] = [
  ["a NUL byte", "before\u0000after"],
  ["a lone surrogate", "before\ud83dafter"],
];

/** A route, with a body it accepts and the field of that body that holds text. */
export interface TextRoute {
  name: string;
  field: string;
  valid: Record<string, unknown>;
  send: (body: string) => Promise<Response>;
}

/** The answer of a refusal: a 4xx with an error in a JSON body, never a 500. */
export async function expectRefusal(res: Response) {
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(res.status).toBeLessThan(500);
  const body = await res.json();
  expect(typeof body.error).toBe("string");
}
