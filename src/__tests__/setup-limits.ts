import { beforeEach, vi } from "vitest";
import { resetLimits } from "@/lib/limits";
import { forgetKept } from "@/lib/kept-channels";

// The limits count in the process, so one test's calls must not use up the next one's; and the channels a workspace hands on to the
// next one are held in the process too, so one test's messages must not open the next one's
beforeEach(() => {
  resetLimits();
  forgetKept();
});

// A browser puts the page's Origin on every POST, PUT, PATCH and DELETE, and the routes refuse one without it (src/lib/
// same-origin.ts). The tests build their requests by hand, so a NextRequest for a mutating method gets the Origin of its
// own address unless the test sets one. A test of the guard itself builds a plain Request, which this leaves alone.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  class NextRequest extends actual.NextRequest {
    constructor(input: ConstructorParameters<typeof actual.NextRequest>[0], init: ConstructorParameters<typeof actual.NextRequest>[1] = {}) {
      const method = (init.method ?? "GET").toUpperCase();
      if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        const headers = new Headers(init.headers as HeadersInit | undefined);
        if (!headers.has("origin")) headers.set("origin", new URL(typeof input === "string" ? input : input.url).origin);
        init = { ...init, headers };
      }
      super(input, init);
    }
  }
  return { ...actual, NextRequest };
});
