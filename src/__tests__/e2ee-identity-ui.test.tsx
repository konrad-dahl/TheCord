// The screens of the identity: the recovery key and its mandatory acknowledgement (with the text that losing every device and the key
// loses the history, in both languages), a new device's code and restore, the approving device, the safety number and the warning
// when a contact's key has changed. The engine is stood in for with the same methods; its own behaviour is in e2ee-identity-engine.test.ts.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ApproveDevice from "@/components/e2ee/ApproveDevice";
import ContactKeyWarning from "@/components/e2ee/ContactKeyWarning";
import DeviceList from "@/components/e2ee/DeviceList";
import IdentitySetup from "@/components/e2ee/IdentitySetup";
import NewDevice from "@/components/e2ee/NewDevice";
import RecoveryKeySetup from "@/components/e2ee/RecoveryKeySetup";
import SafetyNumber from "@/components/e2ee/SafetyNumber";
import type { IdentityClient, IdentityEvent } from "@/components/e2ee/types";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary } from "@/i18n/dictionary";
import { RECOVERY_LOSS_WARNING } from "@/i18n/recovery-warning";
import type { ContactStatus } from "@/lib/e2ee/engine";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const show = (node: React.ReactNode, lang: "en" | "sv" = "en") => act(() => root.render(<I18nProvider lang={lang}>{node}</I18nProvider>));
const click = async (el: Element | null | undefined) => {
  if (!el) throw new Error("nothing to click");
  await act(async () => (el as HTMLElement).click());
};
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const flush = () => act(async () => void (await Promise.resolve()));

const KEY = "ABCDE-FGHJK-MNPQR-STVWX-YZ012-34567-89ABC-DEFGH-JKMNP-QRSTV-WXYZ0";

describe("the recovery key at enrolment", () => {
  it("shows the key and says, in the words the tests hold it to, that losing every device loses the history, with or without the key", async () => {
    for (const lang of ["en", "sv"] as const) {
      show(<RecoveryKeySetup recoveryKey={KEY} onConfirm={async () => {}} />, lang);
      expect(document.body.textContent).toContain(KEY);
      expect(document.querySelector(".e2ee-warning")?.textContent).toBe(RECOVERY_LOSS_WARNING[lang]);
      expect(document.querySelector(".e2ee-ack")?.textContent).toBe(dictionary[lang].e2ee.recoveryAck);
    }
    expect(dictionary.en.e2ee.recoveryAck).toMatch(/lose every device, my message history is gone even if I have this key, .*without the key my identity is gone too/);
    expect(dictionary.sv.e2ee.recoveryAck).toMatch(/förlorar alla enheter är min meddelandehistorik borta även om jag har kvar nyckeln, .*utan nyckeln är även min identitet borta/);
  });

  it("saves the key as a text file made on the device, in both languages", async () => {
    const made: Blob[] = [];
    const create = vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => (made.push(blob as Blob), "blob:key"));
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const press = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    for (const lang of ["en", "sv"] as const) {
      show(<RecoveryKeySetup recoveryKey={KEY} onConfirm={async () => {}} />, lang);
      await click(button(dictionary[lang].e2ee.recoverySave));
    }
    expect(press).toHaveBeenCalledTimes(2);
    expect((press.mock.instances[0] as unknown as HTMLAnchorElement).download).toBe("thecord-recovery-key.txt");
    for (const blob of made) expect(await blob.text()).toContain(`\n${KEY}\n`);
    create.mockRestore();
    revoke.mockRestore();
    press.mockRestore();
  });

  it("does not finish without the box ticked: the button asks for the confirmation and calls nothing", async () => {
    const onConfirm = vi.fn(async () => {});
    show(<RecoveryKeySetup recoveryKey={KEY} onConfirm={onConfirm} />);
    expect(button("Finish set-up")?.getAttribute("aria-disabled")).toBe("true");
    await click(button("Finish set-up"));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(document.querySelector("[role=alert]")?.textContent).toBe(dictionary.en.e2ee.recoveryAckRequired);
    await click(document.querySelector("input[type=checkbox]"));
    expect(button("Finish set-up")?.getAttribute("aria-disabled")).toBe("false");
    await click(button("Finish set-up"));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("copies the key", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    show(<RecoveryKeySetup recoveryKey={KEY} onConfirm={async () => {}} />);
    await click(button("Copy the key"));
    expect(writeText).toHaveBeenCalledWith(KEY);
  });
});

function fakeClient(state: IdentityClient["state"], overrides: Partial<IdentityClient> = {}): IdentityClient {
  return {
    state,
    refresh: vi.fn(async () => ({ deviceId: "d", state: "ready" as const })),
    beginSetup: vi.fn(async () => ({ recoveryKey: KEY })),
    completeSetup: vi.fn(async () => ({ deviceId: "d" })),
    restoreWithRecoveryKey: vi.fn(async () => ({ deviceId: "d" })),
    restoreWithPasskey: vi.fn(async () => ({ deviceId: "d" })),
    requestEnrolment: vi.fn(async () => ({ id: "e1", code: "ABCD-EFGH-JKMN-PQRS", expiresAt: "" })),
    completeEnrolment: vi.fn(async () => ({ done: true, deviceId: "d" })),
    cancelEnrolment: vi.fn(async () => {}),
    waitingEnrolments: vi.fn(async () => []),
    approveEnrolment: vi.fn(async () => ({ deviceId: "d" })),
    recoveryStatus: vi.fn(async () => ({ enrolled: true, acknowledgedAt: null, lockedUntil: null, passkeys: [] })),
    contact: vi.fn(),
    markVerified: vi.fn(),
    acceptKeyChange: vi.fn(),
    ...overrides,
  } as IdentityClient;
}

describe("the first device", () => {
  it("asks for the key, shows it, and only after the acknowledgement completes the set-up", async () => {
    const client = fakeClient("setup");
    const onReady = vi.fn();
    show(<IdentitySetup client={client} onReady={onReady} />);
    await flush();
    expect(client.beginSetup).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain(KEY);
    expect(client.completeSetup).not.toHaveBeenCalled();
    await click(button("Finish set-up"));
    expect(client.completeSetup).not.toHaveBeenCalled();
    await click(document.querySelector("input[type=checkbox]"));
    await click(button("Finish set-up"));
    expect(client.completeSetup).toHaveBeenCalledExactlyOnceWith(true);
    expect(onReady).toHaveBeenCalled();
  });

  it("says so when the device has been taken out of the person's list", async () => {
    show(<IdentitySetup client={fakeClient("removed")} onReady={() => {}} />);
    expect(document.querySelector("[role=alert]")?.textContent).toBe(dictionary.en.e2ee.deviceRemoved);
  });
});

describe("a new device", () => {
  it("shows the code to type on another device and takes the answer when the stream says it came, without asking on a timer", async () => {
    vi.useFakeTimers();
    const client = fakeClient("enrol");
    const handlers: ((e: IdentityEvent) => void)[] = [];
    const subscribe = (h: (e: IdentityEvent) => void) => {
      handlers.push(h);
      return () => handlers.splice(handlers.indexOf(h), 1);
    };
    const onReady = vi.fn();
    show(<NewDevice client={client} subscribe={subscribe} onReady={onReady} />);
    await click(button("Ask a device I already use"));
    expect(document.querySelector(".e2ee-digits")?.textContent).toBe("ABCD-EFGH-JKMN-PQRS");
    // a long wait with no event: nothing is asked
    await act(async () => void vi.advanceTimersByTime(10 * 60_000));
    expect(client.completeEnrolment).not.toHaveBeenCalled();
    await act(async () => handlers.forEach((h) => h({ type: "e2ee.enrolment.requested", id: "other" })));
    expect(client.completeEnrolment).not.toHaveBeenCalled();
    await act(async () => handlers.forEach((h) => h({ type: "e2ee.enrolment.approved", id: "e1" })));
    expect(client.completeEnrolment).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("takes an answer that came while nobody listened: as the page opens, and when the stream comes back", async () => {
    const opened = fakeClient("pending");
    const ready = vi.fn();
    show(<NewDevice client={opened} onReady={ready} />);
    await flush();
    expect(opened.completeEnrolment).toHaveBeenCalledTimes(1);
    expect(ready).toHaveBeenCalledTimes(1);
    act(() => root.render(null));

    const handlers: ((e: IdentityEvent) => void)[] = [];
    const subscribe = (h: (e: IdentityEvent) => void) => (handlers.push(h), () => {});
    const back = async () => act(async () => handlers.forEach((h) => h({ type: "connected" })));
    const complete = vi.fn().mockRejectedValueOnce(new TypeError("no network")).mockResolvedValueOnce({ done: false, deviceId: "d" }).mockResolvedValue({ done: true, deviceId: "d" });
    const client = fakeClient("enrol", { completeEnrolment: complete });
    const onReady = vi.fn();
    show(<NewDevice client={client} subscribe={subscribe} onReady={onReady} />);
    await back();
    expect(complete).not.toHaveBeenCalled(); // nothing was asked for yet
    await click(button("Ask a device I already use"));
    await back();
    expect(document.querySelector("[role=alert]")).toBeNull();
    await back();
    expect(onReady).not.toHaveBeenCalled();
    await back();
    expect(onReady).toHaveBeenCalledTimes(1);
    await back();
    expect(complete).toHaveBeenCalledTimes(3);
  });

  it("tries again by itself when the news came before the network, also for an answer it had taken halfway", async () => {
    vi.useFakeTimers();
    const handlers: ((e: IdentityEvent) => void)[] = [];
    const complete = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(Object.assign(new Error("Bad gateway"), { status: 502 }))
      .mockRejectedValue(Object.assign(new Error("No request is waiting"), { name: "SetupRequiredError" }));
    const onReady = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue(undefined);
    show(<NewDevice client={fakeClient("enrol", { completeEnrolment: complete })} subscribe={(h) => (handlers.push(h), () => {})} onReady={onReady} />);
    await click(button("Ask a device I already use"));
    await act(async () => handlers.forEach((h) => h({ type: "e2ee.enrolment.approved", id: "e1" })));
    expect(document.querySelector("[role=alert]")).toBeNull();
    for (const [ms, asked, opened] of [[2000, 2, 0], [4000, 3, 1], [8000, 4, 2]]) {
      await act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      expect([complete.mock.calls.length, onReady.mock.calls.length]).toEqual([asked, opened]);
    }
    await act(async () => void (await vi.advanceTimersByTimeAsync(10 * 60_000)));
    expect(complete).toHaveBeenCalledTimes(4);
    expect(document.querySelector("[role=alert]")).toBeNull();
    vi.useRealTimers();
  });

  it("offers to ask again when the waiting request has run out", async () => {
    const client = fakeClient("pending", { completeEnrolment: vi.fn().mockRejectedValue(Object.assign(new Error("Enrolment not found"), { status: 404 })) });
    show(<NewDevice client={client} onReady={() => {}} />);
    await flush();
    expect(button(dictionary.en.e2ee.enrolAsk)).toBeTruthy();
    expect(document.body.textContent).not.toContain(dictionary.en.e2ee.enrolWaiting);
    expect(document.querySelector("[role=alert]")).toBeNull();
  });

  it("asks again for a new code, also on a page opened while a request waits and so without the code", async () => {
    const client = fakeClient("pending");
    show(<NewDevice client={client} onReady={() => {}} />);
    expect(document.querySelector(".e2ee-digits")).toBeNull();
    await click(button(dictionary.en.e2ee.enrolAgain));
    expect(client.requestEnrolment).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".e2ee-digits")?.textContent).toBe("ABCD-EFGH-JKMN-PQRS");
  });

  it.each(["en", "sv"] as const)("says when the answer is not from a device the code was typed on, and what to do (%s)", async (lang) => {
    const s = dictionary[lang].e2ee;
    const client = fakeClient("enrol", { completeEnrolment: vi.fn().mockRejectedValue(Object.assign(new Error("not told"), { name: "EnrolmentAnswerError" })) });
    const handlers: ((e: IdentityEvent) => void)[] = [];
    const onReady = vi.fn();
    show(<NewDevice client={client} subscribe={(h) => (handlers.push(h), () => {})} onReady={onReady} />, lang);
    await click(button(s.enrolAsk));
    await act(async () => handlers.forEach((h) => h({ type: "e2ee.enrolment.approved", id: "e1" })));
    expect(document.querySelector("[role=alert]")?.textContent).toBe(s.enrolNotAnswered);
    expect(onReady).not.toHaveBeenCalled();
    // A new code can be asked for, and the recovery key is still there
    expect(button(s.enrolAgain)).toBeTruthy();
    expect(button(s.restoreButton)).toBeTruthy();
  });

  it("restores with the recovery key, removing the other devices by default, and says what went wrong", async () => {
    const restore = vi.fn().mockRejectedValueOnce(Object.assign(new Error("typing mistake"), { name: "RecoveryError" })).mockResolvedValue({ deviceId: "d" });
    const client = fakeClient("enrol", { restoreWithRecoveryKey: restore });
    const onReady = vi.fn();
    show(<NewDevice client={client} onReady={onReady} />);
    const input = document.querySelector<HTMLInputElement>("input[type=text]")!;
    await type(input, KEY.toLowerCase());
    await click(button("Restore"));
    expect(document.querySelector("[role=alert]")?.textContent).toBe(dictionary.en.e2ee.restoreTypo);
    expect(onReady).not.toHaveBeenCalled();
    await click(button("Restore"));
    expect(restore).toHaveBeenLastCalledWith(KEY.toLowerCase(), { revokeOthers: true });
    expect(onReady).toHaveBeenCalled();
  });

  it("tells a locked recovery from a wrong key", async () => {
    const wrong = Object.assign(new Error("POST /recovery/blob: 403 invalid_proof"), { name: "E2eeRemoteError", status: 403 });
    const locked = Object.assign(new Error("POST /recovery/blob: 429 locked"), { name: "E2eeRemoteError", status: 429 });
    const restore = vi.fn().mockRejectedValueOnce(wrong).mockRejectedValueOnce(locked);
    show(<NewDevice client={fakeClient("enrol", { restoreWithRecoveryKey: restore })} onReady={() => {}} />);
    await type(document.querySelector<HTMLInputElement>("input[type=text]")!, KEY);
    await click(button("Restore"));
    expect(document.querySelector("[role=alert]")?.textContent).toBe(dictionary.en.e2ee.restoreWrong);
    await click(button("Restore"));
    expect(document.querySelector("[role=alert]")?.textContent).toBe(dictionary.en.e2ee.restoreLocked);
  });

  it("offers a new start for a person who lost every device and the key", async () => {
    const onStartOver = vi.fn();
    show(<NewDevice client={fakeClient("enrol")} onReady={() => {}} onStartOver={onStartOver} />);
    await click(button("Start over with a new identity"));
    expect(onStartOver).toHaveBeenCalled();
  });
});

describe("the device that approves", () => {
  it("counts the waiting devices when it opens and when the stream says one arrived, and approves the code that is typed", async () => {
    const waiting = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ id: "e1", deviceId: "d", expiresAt: "" }]);
    const client = fakeClient("ready", { waitingEnrolments: waiting });
    const handlers: ((e: IdentityEvent) => void)[] = [];
    show(<ApproveDevice client={client} subscribe={(h) => (handlers.push(h), () => {})} />);
    await flush();
    expect(document.body.textContent).not.toContain("waiting");
    await act(async () => handlers.forEach((h) => h({ type: "e2ee.enrolment.requested", id: "e1" })));
    expect(document.body.textContent).toContain("1 device is waiting");
    await type(document.querySelector<HTMLInputElement>("input")!, "abcd efgh jkmn pqrs");
    await click(button("Add the device"));
    expect(client.approveEnrolment).toHaveBeenCalledWith("abcd efgh jkmn pqrs");
    expect(document.querySelector("[role=status]")?.textContent).toBe(dictionary.en.e2ee.approveDone);
  });

  it("stops counting a request that ran out, which no event tells", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      const waiting = vi.fn().mockResolvedValueOnce([{ id: "e1", deviceId: "d", expiresAt }]).mockResolvedValue([]);
      show(<ApproveDevice client={fakeClient("ready", { waitingEnrolments: waiting })} />);
      await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
      expect(document.body.textContent).toContain("1 device is waiting");
      await act(async () => void (await vi.advanceTimersByTimeAsync(602_000)));
      expect(document.body.textContent).not.toContain("is waiting");
      expect(waiting).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says the code is too old when the request has outlived its ten minutes", async () => {
    const approve = vi.fn().mockRejectedValue(Object.assign(new Error("too old"), { name: "EnrolmentExpiredError" }));
    show(<ApproveDevice client={fakeClient("ready", { approveEnrolment: approve })} />);
    await type(document.querySelector<HTMLInputElement>("input")!, "AAAA-AAAA-AAAA-AAAA");
    await click(button("Add the device"));
    expect(document.querySelector("[role=alert]")?.textContent).toBe(dictionary.en.e2ee.approveExpired);
  });

  it("says no waiting device has the code when none does", async () => {
    const approve = vi.fn().mockRejectedValue(Object.assign(new Error("No waiting device has that code"), { name: "EnrolmentError" }));
    show(<ApproveDevice client={fakeClient("ready", { approveEnrolment: approve })} />);
    await type(document.querySelector<HTMLInputElement>("input")!, "AAAA-AAAA-AAAA-AAAA");
    await click(button("Add the device"));
    expect(document.querySelector("[role=alert]")?.textContent).toBe(dictionary.en.e2ee.approveNoMatch);
  });
});

/** The person's own identity in its short form, above the list. */
const people = { mine: async () => "11111 22222 33333 44444" };

describe("the list of the person's devices", () => {
  const two = [
    { deviceId: "aaaaaaaa-1111", addedAt: "2026-12-01T10:00:00.000Z", current: true },
    { deviceId: "bbbbbbbb-2222", addedAt: null, current: false },
  ];

  it("asks before it removes, keeps the device when told to, and says what could not be done", async () => {
    const revokeDevice = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ pending: 1 });
    const devices = vi.fn().mockResolvedValueOnce(two).mockResolvedValueOnce(two).mockResolvedValue(two.slice(0, 1));
    show(<DeviceList client={{ devices, revokeDevice, people }} refresh={0} />);
    await flush();
    await click(button(dictionary.en.e2ee.devicesRemove));
    expect(document.activeElement).toBe(button(dictionary.en.e2ee.devicesConfirm));
    // Taking it off the list does not take the identity key off it, which matters when somebody else has it
    expect(document.body.textContent).toContain(dictionary.en.e2ee.devicesStolen);
    await click(button(dictionary.en.e2ee.devicesKeep));
    expect(document.activeElement).toBe(button(dictionary.en.e2ee.devicesRemove));
    expect(revokeDevice).not.toHaveBeenCalled();
    expect(button(dictionary.en.e2ee.devicesConfirm)).toBeUndefined();

    await click(button(dictionary.en.e2ee.devicesRemove));
    await click(button(dictionary.en.e2ee.devicesConfirm));
    expect(revokeDevice).toHaveBeenCalledExactlyOnceWith("bbbbbbbb-2222");
    expect(document.querySelector("[role=alert]")?.textContent).toBe(dictionary.en.e2ee.devicesRemoveFailed);
    expect(document.querySelectorAll("li")).toHaveLength(2);

    await click(button(dictionary.en.e2ee.devicesConfirm));
    await flush();
    expect(document.querySelectorAll("li")).toHaveLength(1);
    expect(document.querySelector("[role=status]")?.textContent).toBe(`${dictionary.en.e2ee.devicesRemoved} ${dictionary.en.e2ee.devicesPending(1)}`);
  });

  it("says the list could not be read, in Swedish too, and reads it again when asked", async () => {
    const devices = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(two);
    show(<DeviceList client={{ devices, revokeDevice: vi.fn(), people }} refresh={0} />, "sv");
    await flush();
    expect(document.querySelector("[role=alert]")?.textContent).toBe(dictionary.sv.e2ee.devicesReadFailed);
    await click(button(dictionary.sv.e2ee.devicesTryAgain));
    await flush();
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(document.querySelectorAll("li")).toHaveLength(2);
  });
});

const contact = (over: Partial<ContactStatus> = {}): ContactStatus => ({
  userId: "u-bertil",
  identityKey: "key-now",
  status: "unchanged",
  verified: false,
  deferred: false,
  safetyNumber: "12345 67890 12345 67890 12345 67890 12345 67890 12345 67890 12345 67890",
  qr: "TC-SN1:AAAA",
  devices: [],
  ...over,
});

describe("a contact", () => {
  it("shows the safety number and its QR, and marks it verified when the numbers match", async () => {
    const onVerified = vi.fn(async () => {});
    show(<SafetyNumber name="Bertil" contact={contact()} onVerified={onVerified} />);
    expect(document.querySelector(".e2ee-digits code")?.textContent).toBe(contact().safetyNumber);
    expect(document.querySelector(".factor-qr svg")).not.toBeNull();
    await click(button("The numbers match"));
    expect(onVerified).toHaveBeenCalled();
    show(<SafetyNumber name="Bertil" contact={contact({ verified: true })} onVerified={onVerified} />);
    expect(document.querySelector("[role=status]")?.textContent).toBe(dictionary.en.e2ee.safetyVerified);
  });

  it("asks for the comparison in a first conversation, in both languages, and lets it wait", async () => {
    const onLater = vi.fn(async () => {});
    show(<SafetyNumber name="Bertil" contact={contact()} onVerified={async () => {}} first onLater={onLater} />);
    expect(document.querySelector(".e2ee-safety .settings-lead")?.textContent).toBe(dictionary.en.e2ee.safetyFirstLead("Bertil"));
    await click(button("Not now"));
    expect(onLater).toHaveBeenCalledTimes(1);
    show(<SafetyNumber name="Bertil" contact={contact()} onVerified={async () => {}} first onLater={onLater} />, "sv");
    expect(document.querySelector(".e2ee-safety .settings-lead")?.textContent).toBe(dictionary.sv.e2ee.safetyFirstLead("Bertil"));
    expect(button("Inte nu")).toBeTruthy();
    // without the ask, the lead is the plain one and nothing offers to leave it
    show(<SafetyNumber name="Bertil" contact={contact()} onVerified={async () => {}} />);
    expect(document.querySelector(".e2ee-safety .settings-lead")?.textContent).toBe(dictionary.en.e2ee.safetyLead);
    expect(document.body.textContent).not.toContain("Not now");
  });

  it("shows nothing for a key that has not changed", () => {
    show(<ContactKeyWarning name="Bertil" contact={contact()} onAccept={async () => {}} />);
    expect(container.textContent).toBe("");
  });

  it("says that the key moved again while the person compared, since the number on the page is another now", async () => {
    const changed = contact({ status: "changed", previousSafetyNumber: "11111 11111" });
    show(<ContactKeyWarning name="Bertil" contact={changed} onAccept={async () => {}} />);
    await click(button("The numbers match"));
    await flush();
    expect(container.textContent).not.toContain(dictionary.en.e2ee.contactChangedAgain);
    show(<ContactKeyWarning name="Bertil" contact={changed} onAccept={async () => "moved"} />);
    await click(button("The numbers match"));
    await flush();
    expect(container.textContent).toContain(dictionary.en.e2ee.contactChangedAgain);
  });

  it("warns when the key has changed, with the old and the new safety number, in both languages, and accepts only when told to", async () => {
    const onAccept = vi.fn(async () => {});
    const changed = contact({ status: "changed", previousSafetyNumber: "11111 11111 11111 11111 11111 11111 11111 11111 11111 11111 11111 11111" });
    show(<ContactKeyWarning name="Bertil" contact={changed} onAccept={onAccept} />);
    expect(document.querySelector("[role=alert] h3")?.textContent).toBe("Bertil's security key has changed");
    expect(document.body.textContent).toContain(changed.previousSafetyNumber);
    expect(document.body.textContent).toContain(changed.safetyNumber);
    expect(onAccept).not.toHaveBeenCalled();
    expect(document.querySelector("[role=alert] .factor-qr svg")).not.toBeNull();
    await click(button("Accept without comparing"));
    expect(onAccept).toHaveBeenLastCalledWith(false);
    await click(button("The numbers match: accept the new key"));
    expect(onAccept).toHaveBeenLastCalledWith(true);
    expect(onAccept).toHaveBeenCalledTimes(2);
    show(<ContactKeyWarning name="Bertil" contact={changed} onAccept={onAccept} />, "sv");
    expect(document.querySelector("[role=alert] h3")?.textContent).toBe("Bertils säkerhetsnyckel har ändrats");
  });
});
