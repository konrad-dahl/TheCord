// The look of the second-factor screens is built from a few parts with behaviour of their own: the six-box code field over one
// real input, the swap to a backup code, the choice of method in the set-up, the steps with their count, the key with its copy
// button, and the focus of the ten-minute prompt. What the screens send and when is tested in second-factor-ui.test.tsx.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ReverificationHost from "@/components/auth/ReverificationHost";
import SecondFactorGate from "@/components/auth/SecondFactorGate";
import { I18nProvider } from "@/i18n/I18nProvider";
import { fetchWithReverification } from "@/lib/reverify-client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@clerk/nextjs", () => ({ useClerk: () => ({ signOut: vi.fn() }) }));

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();
const writeText = vi.fn();

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const setup = { secret: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", spacedSecret: "ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567", otpauthUrl: "otpauth://x", qrSvg: '<svg viewBox="0 0 1 1"><path d="M0 0h1v1h-1z"/></svg>' };

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  router.refresh.mockReset();
  fetchMock.mockReset();
  writeText.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("PublicKeyCredential", class {});
  Object.defineProperty(navigator, "credentials", { value: { create: vi.fn(), get: vi.fn() }, configurable: true });
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "credentials");
  Reflect.deleteProperty(navigator, "clipboard");
});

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
const paste = async (input: HTMLInputElement, text: string) => {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
  await act(async () => void input.dispatchEvent(event));
  return event;
};
const submit = async (form: Element | null) => {
  await act(async () => {
    form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
};
const flush = () => act(async () => void (await Promise.resolve()));
const confirm = () => document.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
const cells = () => [...document.querySelectorAll(".sf-code-cell")].map((cell) => cell.textContent);

describe("the code field", () => {
  it("is one input drawn as six boxes, and keeps digits only", async () => {
    show(<SecondFactorGate step="verify" totp passkeys={0} />);
    expect(document.querySelectorAll("input")).toHaveLength(1);
    expect(cells()).toEqual(["", "", "", "", "", ""]);
    const input = container.querySelector("input")!;
    expect(input.getAttribute("autocomplete")).toBe("one-time-code");
    expect(input.getAttribute("inputmode")).toBe("numeric");
    await type(input, "12a3-4");
    expect(input.value).toBe("1234");
    expect(cells()).toEqual(["1", "2", "3", "4", "", ""]);
    await type(input, "1234567890");
    expect(input.value).toBe("123456");
  });

  it("takes a pasted code with spaces or a dash as six digits", async () => {
    show(<SecondFactorGate step="verify" totp passkeys={0} />);
    const input = container.querySelector("input")!;
    const event = await paste(input, " 482 913 ");
    expect(event.defaultPrevented).toBe(true);
    expect(input.value).toBe("482913");
    await paste(input, "123-456");
    expect(input.value).toBe("123456");
  });

  it("holds the button back until all six digits are there", async () => {
    show(<SecondFactorGate step="verify" totp passkeys={0} />);
    const input = container.querySelector("input")!;
    expect(confirm().disabled).toBe(true);
    await type(input, "12345");
    expect(confirm().disabled).toBe(true);
    await type(input, "123456");
    expect(confirm().disabled).toBe(false);
  });

  it("keeps what was typed and marks the field when the code is wrong", async () => {
    show(<SecondFactorGate step="verify" totp passkeys={0} />);
    fetchMock.mockResolvedValueOnce(reply(403, { error: "invalid_code" }));
    const input = container.querySelector("input")!;
    await type(input, "000000");
    await submit(container.querySelector("form"));
    expect(input.value).toBe("000000");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector(".sf-code[data-invalid]")).not.toBeNull();
    expect(input.getAttribute("aria-describedby")).toContain("-error");
    expect(container.querySelector(".inline-error")?.textContent).toContain("That code is not right");
  });

  it("swaps to a plain field for a backup code and sends it as typed", async () => {
    show(<SecondFactorGate step="verify" totp passkeys={0} />);
    await click(buttonByText("Use a backup code"));
    const input = container.querySelector("input")!;
    expect(container.querySelector(".sf-code")).toBeNull();
    expect(input.getAttribute("inputmode")).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(container.querySelector("label")?.textContent).toBe("Backup code");
    await type(input, "abcde-fghij");
    expect(input.value).toBe("abcde-fghij");
    fetchMock.mockResolvedValueOnce(reply(200, { ok: true }));
    await submit(container.querySelector("form"));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ method: "code", code: "abcde-fghij" });
    // and back to the boxes, empty
    await click(buttonByText("Use the app code"));
    expect(container.querySelectorAll(".sf-code-cell")).toHaveLength(6);
    expect(container.querySelector("input")!.value).toBe("");
  });

  it("is in Swedish on a Swedish page", () => {
    show(<SecondFactorGate step="verify" totp passkeys={0} />, "sv");
    expect(container.querySelector("label")?.textContent).toBe("Sexsiffrig kod");
    expect(buttonByText("Använd en reservkod")).toBeDefined();
  });
});

describe("the check", () => {
  it("makes the passkey the main action when the person has no authenticator app, and the quiet one when they have both", () => {
    show(<SecondFactorGate step="verify" totp={false} passkeys={1} />);
    expect(buttonByText("Use a passkey")?.className).not.toContain("btn-secondary");
    expect(container.querySelector(".sf-divider")).toBeNull();
    show(<SecondFactorGate step="verify" totp passkeys={1} />);
    expect(buttonByText("Use a passkey")?.className).toContain("btn-secondary");
    expect(container.querySelector(".sf-divider")?.textContent).toBe("or");
  });

  it("has one heading, the title of the card, and a sign-out inside it", () => {
    show(<SecondFactorGate step="verify" totp passkeys={0} />);
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelector(".sf-card h1")?.textContent).toBe("Confirm it is you");
    expect(container.querySelector(".sf-card .sf-foot")?.textContent).toContain("Not you?");
  });
});

describe("choosing how to set up", () => {
  it("offers the two methods as tabs, the authenticator app first, and moves between them with the arrow keys", async () => {
    show(<SecondFactorGate step="enrol" totp={false} passkeys={0} />);
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Authenticator app", "Passkeys"]);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1]);
    const panels = [...container.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
    expect(panels.map((panel) => panel.hidden)).toEqual([false, true]);
    await act(async () => void tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })));
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    expect(document.activeElement).toBe(tabs[1]);
    expect(panels.map((panel) => panel.hidden)).toEqual([true, false]);
    expect(buttonByText("Add a passkey")).toBeDefined();
    await act(async () => void tabs[1].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })));
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
  });

  it("takes the choice away once the authenticator secret exists, so the two ways never run at once", async () => {
    show(<SecondFactorGate step="enrol" totp={false} passkeys={0} />);
    fetchMock.mockResolvedValueOnce(reply(200, setup));
    await click(buttonByText("Set up an authenticator app"));
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(container.querySelector(".factor-qr svg")).not.toBeNull();
  });
});

describe("the authenticator set-up", () => {
  it("says where the person is: step 1 of 2 with the code and the key, step 2 of 2 with the backup codes", async () => {
    show(<SecondFactorGate step="enrol" totp={false} passkeys={0} />);
    fetchMock.mockResolvedValueOnce(reply(200, setup));
    await click(buttonByText("Set up an authenticator app"));
    expect(container.querySelector(".sf-steps-label")?.textContent).toBe("Step 1 of 2");
    expect(container.querySelectorAll(".sf-steps-bar[data-done]")).toHaveLength(1);
    expect(container.querySelector(".factor-key code")?.textContent).toBe(setup.spacedSecret);
    // the code field is there at once, beside the picture
    expect(container.querySelector(".sf-code")).not.toBeNull();
    expect(container.querySelector("form")?.textContent).not.toContain("backup");

    const codes = Array.from({ length: 10 }, (_, i) => `abcd${i}-efgh${i}`);
    fetchMock.mockResolvedValueOnce(reply(200, { backupCodes: codes }));
    await type(container.querySelector("input")!, "123456");
    await submit(container.querySelector("form"));
    expect(container.querySelector(".sf-steps-label")?.textContent).toBe("Step 2 of 2");
    expect(container.querySelectorAll(".sf-steps-bar[data-done]")).toHaveLength(2);
    expect(container.querySelector(".sf-subtitle")?.textContent).toBe("Save your backup codes");
  });

  it("copies the key as one string, without the spaces", async () => {
    show(<SecondFactorGate step="enrol" totp={false} passkeys={0} />);
    fetchMock.mockResolvedValueOnce(reply(200, setup));
    await click(buttonByText("Set up an authenticator app"));
    await click(buttonByText("Copy key"));
    expect(writeText).toHaveBeenCalledWith(setup.secret);
    expect(buttonByText("Copied")).toBeDefined();
  });

  it("counts the steps in Swedish too", async () => {
    show(<SecondFactorGate step="enrol" totp={false} passkeys={0} />, "sv");
    fetchMock.mockResolvedValueOnce(reply(200, setup));
    await click(buttonByText("Ställ in en autentiseringsapp"));
    expect(container.querySelector(".sf-steps-label")?.textContent).toBe("Steg 1 av 2");
    expect(buttonByText("Kopiera nyckeln")).toBeDefined();
  });
});

describe("the ten-minute prompt", () => {
  it("puts the focus in the code field when it opens, and the heading names the dialog", async () => {
    show(<ReverificationHost totp passkeys={1} />);
    fetchMock.mockResolvedValueOnce(reply(403, { error: "reverification_required" }));
    await act(async () => void fetchWithReverification("/api/x", { method: "DELETE" }));
    await flush();
    const dialog = document.querySelector("dialog")!;
    expect(dialog.getAttribute("aria-labelledby")).toBe("reverify-title");
    expect(dialog.querySelector("h2#reverify-title")?.textContent).toBe("Confirm it is you again");
    expect(document.activeElement).toBe(dialog.querySelector("input"));
    expect(dialog.querySelector(".sf-divider")).not.toBeNull();
    await click(buttonByText("Cancel"));
  });
});
