// The plaintext message routes answer 409 `end_to_end_required` once the encryption switch is on, and nothing before it.
import { afterEach, describe, expect, it } from "vitest";
import { plaintextRefused } from "@/lib/e2ee-server/flag";

describe("plaintext writes and the encryption switch", () => {
  afterEach(() => {
    delete process.env.E2EE_ENABLED;
  });

  it("are allowed while the switch is off", () => {
    delete process.env.E2EE_ENABLED;
    expect(plaintextRefused()).toBeNull();
  });

  it("are refused with 409 end_to_end_required once the switch is on", async () => {
    process.env.E2EE_ENABLED = "true";
    const refused = plaintextRefused();
    expect(refused?.status).toBe(409);
    expect(await refused!.json()).toMatchObject({ code: "end_to_end_required" });
  });
});
