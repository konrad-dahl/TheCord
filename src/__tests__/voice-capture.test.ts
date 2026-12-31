// What this browser kept of the sound settings, read back: it is the person's own text store, which anything may have written.
import { describe, expect, it } from "vitest";
import { DEFAULT_CAPTURE, parseCapture } from "@/lib/voice/capture";

describe("the kept sound settings", () => {
  it.each([null, "", "{", "null", "[]", "7", '{"microphone":"studio","echoCancellation":"no"}', '{"microphone":{"id":""}}'])("reads %s as the default", (raw) => {
    expect(parseCapture(raw)).toEqual(DEFAULT_CAPTURE);
  });

  it("takes what is whole and leaves the rest at the default", () => {
    expect(parseCapture('{"microphone":{"id":"a","label":"A","more":1},"echoCancellation":false,"autoGainControl":0}')).toEqual({
      ...DEFAULT_CAPTURE,
      microphone: { id: "a", label: "A" },
      echoCancellation: false,
    });
  });
});
