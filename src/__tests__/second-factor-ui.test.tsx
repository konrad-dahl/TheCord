// The browser half of the second factor: the retry after `reverification_required` and the prompt behind it, the check a
// session shows before the app opens, enrolling an authenticator app, and the passkeys list in Settings.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ReverificationHost from "@/components/auth/ReverificationHost";
import SecondFactorGate from "@/components/auth/SecondFactorGate";
import TotpSetup from "@/components/auth/TotpSetup";
import TwoStepSettings from "@/components/settings/TwoStepSettings";
import { I18nProvider } from "@/i18n/I18nProvider";
import { fetchWithReverification } from "@/lib/reverify-client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@clerk/nextjs", () => ({ useClerk: () => ({ signOut: vi.fn() }) }));

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();
const credentials = { create: vi.fn(), get: vi.fn() };

type Answer = { status: number; body: unknown };
const answers = (...list: Answer[]) => {
  fetchMock.mockReset();
  for (const { status, body } of list) fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
};
const stale: Answer = { status: 403, body: { error: "reverification_required" } };
const ok: Answer = { status: 200, body: { ok: true } };

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  router.refresh.mockReset();
  fetchMock.mockReset();
  credentials.create.mockReset();
  credentials.get.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  // jsdom has no WebAuthn: the browser's two calls are stood in for
  vi.stubGlobal("PublicKeyCredential", class {});
  Object.defineProperty(navigator, "credentials", { value: credentials, configurable: true });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "credentials");
});

const bytes = (...values: number[]) => new Uint8Array(values).buffer;

const show = (node: React.ReactNode, lang: "en" | "sv" = "en") => act(() => root.render(<I18nProvider lang={lang}>{node}</I18nProvider>));
const click = async (el: Element | null | undefined) => {
  if (!el) throw new Error("nothing to click");
  await act(async () => (el as HTMLElement).click());
};
const buttonByText = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const submit = async (form: Element | null) => {
  await act(async () => {
    form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
};
const flush = () => act(async () => void (await Promise.resolve()));

describe("fetchWithReverification", () => {
  it("returns an ordinary answer untouched", async () => {
    answers({ status: 200, body: { fine: true } });
    const response = await fetchWithReverification("/api/x", { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ fine: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not ask for a proof on another 403, or when no prompt is mounted", async () => {
    answers({ status: 403, body: { error: "Forbidden" } });
    expect((await fetchWithReverification("/api/x")).status).toBe(403);
    answers(stale);
    const response = await fetchWithReverification("/api/x");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "reverification_required" });
  });

  it("shows the prompt on reverification_required, takes a code, and sends the same request again", async () => {
    show(<ReverificationHost totp passkeys={0} />);
    answers(stale, ok, { status: 200, body: { done: true } });
    let result: Promise<Response> | undefined;
    await act(async () => {
      result = fetchWithReverification("/api/servers/s1", { method: "DELETE", body: "{}" });
    });
    await flush();
    const input = document.querySelector<HTMLInputElement>("dialog input");
    expect(document.querySelector("dialog h2")?.textContent).toBe("Confirm it is you again");
    expect(input).not.toBeNull();
    await type(input!, "123456");
    await submit(document.querySelector("dialog form"));
    const response = await result!;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ done: true });
    expect(fetchMock.mock.calls.map((call) => [call[0], call[1]?.method])).toEqual([
      ["/api/servers/s1", "DELETE"],
      ["/api/user/second-factor/verify", "POST"],
      ["/api/servers/s1", "DELETE"],
    ]);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ method: "code", code: "123456" });
    expect(fetchMock.mock.calls[2][1].body).toBe("{}");
  });

  it("gives back the first answer when the person cancels, and sends nothing again", async () => {
    show(<ReverificationHost totp passkeys={0} />);
    answers(stale);
    let result: Promise<Response> | undefined;
    await act(async () => {
      result = fetchWithReverification("/api/servers/s1", { method: "DELETE" });
    });
    await flush();
    await click(buttonByText("Cancel"));
    const response = await result!;
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "reverification_required" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the prompt open with the reason when the code is wrong", async () => {
    show(<ReverificationHost totp passkeys={0} />);
    answers(stale, { status: 403, body: { error: "invalid_code" } });
    await act(async () => void fetchWithReverification("/api/x", { method: "DELETE" }));
    await flush();
    await type(document.querySelector<HTMLInputElement>("dialog input")!, "000000");
    await submit(document.querySelector("dialog form"));
    expect(document.querySelector("dialog .inline-error")?.textContent).toContain("That code is not right");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("offers a passkey as well when the person has one, in Swedish on a Swedish page", async () => {
    show(<ReverificationHost totp={false} passkeys={2} />, "sv");
    answers(stale);
    await act(async () => void fetchWithReverification("/api/x", { method: "DELETE" }));
    await flush();
    expect(document.querySelector("dialog h2")?.textContent).toBe("Bekräfta att det är du igen");
    expect(document.querySelector("dialog input")).toBeNull();
    expect(buttonByText("Använd en passkey")).toBeDefined();
  });
});

describe("the check a session shows before the app opens", () => {
  it("takes a code, posts it, and asks the server to render the page again", async () => {
    show(<SecondFactorGate step="verify" totp passkeys={0} />);
    expect(document.querySelector("h1")?.textContent).toBe("Confirm it is you");
    answers(ok);
    await type(container.querySelector("input")!, "654321");
    await submit(container.querySelector("form"));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ method: "code", code: "654321" });
    expect(router.refresh).toHaveBeenCalled();
  });

  it("goes back to the way into the chat when the address names one, and renders the page again otherwise", async () => {
    const back = `/chat-enter?to=%2Fservers%2F1&n=${"a".repeat(43)}`;
    for (const [search, expected] of [
      [`?enter=${encodeURIComponent(back)}`, back],
      ["?enter=https%3A%2F%2Fevil.example%2F", null],
      ["?enter=%2F%2Fevil.example", null],
      ["?enter=%2Fsettings", null],
      ["", null],
    ] as const) {
      const assign = vi.fn();
      vi.stubGlobal("location", { search, assign });
      router.refresh.mockReset();
      show(<SecondFactorGate step="verify" totp passkeys={0} />);
      answers(ok);
      await type(container.querySelector("input")!, "654321");
      await submit(container.querySelector("form"));
      if (expected) {
        expect(assign, search).toHaveBeenCalledWith(expected);
        expect(router.refresh, search).not.toHaveBeenCalled();
      } else {
        expect(assign, search).not.toHaveBeenCalled();
        expect(router.refresh, search).toHaveBeenCalled();
      }
    }
  });

  it("says when the factor is locked, in minutes", async () => {
    show(<SecondFactorGate step="verify" totp passkeys={0} />);
    answers({ status: 429, body: { error: "locked", retryAfterSeconds: 900 } });
    await type(container.querySelector("input")!, "654321");
    await submit(container.querySelector("form"));
    expect(container.querySelector(".inline-error")?.textContent).toBe("Too many wrong codes. Try again in 15 minutes.");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("shows the code field and the passkey button for a person with both, and only what they have otherwise", () => {
    show(<SecondFactorGate step="verify" totp passkeys={1} />);
    expect(container.querySelector("input")).not.toBeNull();
    expect(buttonByText("Use a passkey")).toBeDefined();
    show(<SecondFactorGate step="verify" totp={false} passkeys={1} />);
    expect(container.querySelector("input")).toBeNull();
    expect(buttonByText("Use a passkey")).toBeDefined();
  });

  it("sends a person with no factor to set one up, and does not offer to check", () => {
    show(<SecondFactorGate step="enrol" totp={false} passkeys={0} />);
    expect(document.querySelector("h1")?.textContent).toBe("Set up two-step sign-in");
    expect(buttonByText("Set up an authenticator app")).toBeDefined();
    expect(buttonByText("Confirm")).toBeUndefined();
  });

  it("says an impersonated session cannot open TheCord", () => {
    show(<SecondFactorGate step="verify" totp passkeys={0} impersonated />);
    expect(container.textContent).toContain("cannot open TheCord");
    expect(container.querySelector("input")).toBeNull();
  });
});

describe("enrolling an authenticator app", () => {
  const setup = { secret: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", spacedSecret: "ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567", otpauthUrl: "otpauth://x", qrSvg: '<svg viewBox="0 0 1 1"><path d="M0 0h1v1h-1z"/></svg>' };

  it("shows the QR code and the key, confirms with a code, shows ten backup codes once and then goes on", async () => {
    const done = vi.fn();
    show(<TotpSetup onDone={done} />);
    answers({ status: 200, body: setup });
    await click(buttonByText("Set up an authenticator app"));
    expect(container.querySelector(".factor-qr svg")).not.toBeNull();
    expect(container.querySelector(".factor-key code")?.textContent).toBe(setup.spacedSecret);

    const codes = Array.from({ length: 10 }, (_, i) => `abcd${i}-efgh${i}`);
    answers({ status: 200, body: { backupCodes: codes } });
    await type(container.querySelector("input")!, "123456");
    await submit(container.querySelector("form"));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ code: "123456" });
    expect([...container.querySelectorAll(".factor-code-list code")].map((c) => c.textContent)).toEqual(codes);
    expect(done).not.toHaveBeenCalled();
    await click(buttonByText("I have saved them"));
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("keeps the form and says why when the code is wrong", async () => {
    show(<TotpSetup onDone={vi.fn()} />);
    answers({ status: 200, body: setup });
    await click(buttonByText("Set up an authenticator app"));
    answers({ status: 403, body: { error: "invalid_code" } });
    await type(container.querySelector("input")!, "000000");
    await submit(container.querySelector("form"));
    expect(container.querySelector(".inline-error")?.textContent).toContain("That code is not right");
    expect(container.querySelector(".factor-code-list")).toBeNull();
  });
});

describe("passkeys in the browser", () => {
  it("checks one as the second step: options, the browser's signature, then the proof", async () => {
    show(<SecondFactorGate step="verify" totp={false} passkeys={1} />);
    answers({ status: 200, body: { rpId: "localhost", challenge: "AQID", timeout: 120000, userVerification: "required", allowCredentials: [{ type: "public-key", id: "BAUG" }] } }, ok);
    credentials.get.mockResolvedValue({ id: "BAUG", response: { clientDataJSON: bytes(1, 2), authenticatorData: bytes(3), signature: bytes(251, 255) }, getClientExtensionResults: () => ({}) });
    await click(buttonByText("Use a passkey"));
    await flush();
    const asked = credentials.get.mock.calls[0][0].publicKey;
    expect(asked.rpId).toBe("localhost");
    expect(new Uint8Array(asked.challenge)).toEqual(new Uint8Array([1, 2, 3]));
    expect(new Uint8Array(asked.allowCredentials[0].id)).toEqual(new Uint8Array([4, 5, 6]));
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual(["/api/user/second-factor/passkeys/authenticate/options", "/api/user/second-factor/verify"]);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ method: "passkey", credential: { id: "BAUG", clientDataJSON: "AQI", authenticatorData: "Aw", signature: "-_8" } });
    expect(router.refresh).toHaveBeenCalled();
  });

  it("says so when the person closes the browser's dialog", async () => {
    show(<SecondFactorGate step="verify" totp={false} passkeys={1} />);
    answers({ status: 200, body: { rpId: "localhost", challenge: "AQID", timeout: 1, userVerification: "required", allowCredentials: [] } });
    credentials.get.mockRejectedValue(new DOMException("cancelled", "NotAllowedError"));
    await click(buttonByText("Use a passkey"));
    await flush();
    expect(container.querySelector(".inline-error")?.textContent).toBe("The passkey was not used. Try again.");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("registers one with a name, asks for PRF, and sends what the browser made", async () => {
    show(<TwoStepSettings totp={false} backupCodesLeft={0} passkeys={[]} />);
    const options = {
      rp: { id: "localhost", name: "TheCord" },
      user: { id: "AQID", name: "Anna", displayName: "Anna" },
      challenge: "BAUG",
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      timeout: 120000,
      attestation: "none",
      excludeCredentials: [],
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    };
    answers({ status: 200, body: options }, { status: 201, body: { passkey: {} } });
    credentials.create.mockResolvedValue({
      id: "BwgJ",
      response: { clientDataJSON: bytes(1), attestationObject: bytes(2), getTransports: () => ["internal"] },
      getClientExtensionResults: () => ({ prf: { enabled: true } }),
    });
    const form = [...container.querySelectorAll("form")].find((f) => f.textContent?.includes("Add a passkey"))!;
    await type(form.querySelector("input")!, "  Laptop ");
    await submit(form);
    await flush();
    const made = credentials.create.mock.calls[0][0].publicKey;
    expect(made.extensions).toEqual({ prf: {} });
    expect(made.authenticatorSelection.userVerification).toBe("required");
    expect(new Uint8Array(made.challenge)).toEqual(new Uint8Array([4, 5, 6]));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      name: "Laptop",
      credential: { id: "BwgJ", clientDataJSON: "AQ", attestationObject: "Ag", transports: ["internal"], extensions: { prf: { enabled: true } } },
    });
    expect(container.textContent).toContain("Added Laptop.");
    expect(router.refresh).toHaveBeenCalled();
  });

  it("says a passkey cannot be used where the browser has none of it", () => {
    vi.stubGlobal("PublicKeyCredential", undefined);
    show(<SecondFactorGate step="verify" totp={false} passkeys={1} />);
    expect(container.textContent).toContain("This browser cannot use passkeys.");
    expect(buttonByText("Use a passkey")).toBeUndefined();
  });
});

describe("the settings section", () => {
  const key = { id: "p1", name: "Laptop", createdAt: "2026-12-01T10:00:00Z", lastUsedAt: null, backedUp: true };

  it("lists the passkeys with when they were added, and removes one, asking again when the proof is stale", async () => {
    show(
      <>
        <ReverificationHost totp passkeys={1} />
        <TwoStepSettings totp={false} backupCodesLeft={0} passkeys={[key]} />
      </>,
    );
    expect(container.querySelector(".factor-passkey-name")?.textContent).toBe("Laptop");
    expect(container.querySelector(".factor-passkey-text")?.textContent).toContain("Not used yet");
    expect(container.querySelector(".factor-passkey-text")?.textContent).toContain("Synced between your devices");

    answers(stale, ok, ok);
    await click(container.querySelector('button[aria-label="Remove the passkey Laptop"]'));
    await flush();
    await type(document.querySelector<HTMLInputElement>("dialog input")!, "123456");
    await submit(document.querySelector("dialog form"));
    await flush();
    expect(fetchMock.mock.calls.map((call) => [call[0], call[1]?.method])).toEqual([
      ["/api/user/second-factor/passkeys/p1", "DELETE"],
      ["/api/user/second-factor/verify", "POST"],
      ["/api/user/second-factor/passkeys/p1", "DELETE"],
    ]);
    expect(router.refresh).toHaveBeenCalled();
  });

  it("asks for a fresh second step before an authenticator app is set up, then asks for the secret again", async () => {
    show(
      <>
        <ReverificationHost totp={false} passkeys={1} />
        <TwoStepSettings totp={false} backupCodesLeft={0} passkeys={[key]} />
      </>,
    );
    answers(stale);
    await click(buttonByText("Set up an authenticator app"));
    await flush();
    expect(document.querySelector("dialog")?.textContent).toContain("Use a passkey");
    await click(document.querySelector("dialog .sf-cancel"));
    await flush();
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual(["/api/user/second-factor/totp/setup"]);
    expect(container.querySelector(".inline-error")).not.toBeNull();
  });

  it("shows the authenticator app as on with its backup codes left, and asks for a code to make new ones or turn it off", async () => {
    show(<TwoStepSettings totp backupCodesLeft={7} passkeys={[]} />);
    expect(container.textContent).toContain("On");
    expect(container.textContent).toContain("7 of 10 backup codes left");
    expect(container.querySelectorAll("form")).toHaveLength(1); // the passkey form only: no code is asked for until a button is pressed

    await click(buttonByText("Turn off authenticator app"));
    answers({ status: 403, body: { error: "invalid_code" } });
    await type(container.querySelector("input")!, "000000");
    await submit(container.querySelector("form"));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/user/second-factor/totp/disable");
    expect(container.querySelector(".inline-error")?.textContent).toContain("That code is not right");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("shows new backup codes once after a right code", async () => {
    show(<TwoStepSettings totp backupCodesLeft={2} passkeys={[]} />);
    await click(buttonByText("Make new backup codes"));
    answers({ status: 200, body: { backupCodes: ["aaaaa-bbbbb", "ccccc-ddddd"] } });
    await type(container.querySelector("input")!, "123456");
    await submit(container.querySelector("form"));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/user/second-factor/backup-codes");
    expect([...container.querySelectorAll(".factor-code-list code")].map((c) => c.textContent)).toEqual(["aaaaa-bbbbb", "ccccc-ddddd"]);
  });

  it("stops offering to add a passkey at ten", () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({ ...key, id: `p${i}`, name: `Key ${i}` }));
    show(<TwoStepSettings totp={false} backupCodesLeft={0} passkeys={ten} />);
    expect(container.textContent).toContain("You can register up to 10 passkeys.");
    expect(buttonByText("Add a passkey")).toBeUndefined();
  });
});
