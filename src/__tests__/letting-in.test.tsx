// The one press that lets a person into a server on end-to-end encryption, and what the members see of who is in: the list in the
// settings (DeviceJoinApproval), the notes over the messages and the panel under the member list (GroupPeople). The device is a
// stand-in that writes down what it is asked, in order; what it decides is tested in e2ee-admission.test.ts.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GroupPeople, { ConfirmOwner, GroupPeopleNote, GroupPeopleProvider, PeopleToLetIn, useShowGroup, type GroupView } from "@/components/chat/GroupPeople";
import DeviceJoinApproval from "@/components/server/DeviceJoinApproval";
import { I18nProvider } from "@/i18n/I18nProvider";
import { dictionary, type Lang } from "@/i18n/dictionary";
import type { E2eeClient } from "@/lib/e2ee/client";
import type { Applicant, ShownPerson } from "@/lib/e2ee/people";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/components/LocalTime", () => ({ default: () => null }));

const EVE = "11111 22222 33333 44444";
const FAY = "55555 66666 77777 88888";
const pending = [
  { userId: "u-eve", name: "Alice", avatarId: null, requestedAt: "2026-12-29T10:00:00.000Z" },
  { userId: "u-fay", name: "Alice", avatarId: null, requestedAt: "2026-12-29T11:00:00.000Z" },
  { userId: "u-gus", name: "Gus", avatarId: null, requestedAt: "2026-12-29T12:00:00.000Z" },
];
const found: Applicant[] = [
  { userId: "u-eve", key: "key-eve", short: EVE, changed: false, kind: "request" },
  { userId: "u-fay", key: "key-fay", short: FAY, changed: false, kind: "request" },
  { userId: "u-gus", key: null, short: null, changed: false, kind: "request" },
];

let host: HTMLDivElement;
let root: Root;
let log: string[];
let listed: Applicant[];
let answer: { ok: boolean; status: number; body: unknown };

function device(options: { state?: string; joined?: boolean; unnamed?: true; held?: boolean; wasSealed?: boolean; approve?: () => Promise<void> } = {}) {
  const say = (line: string) => void log.push(line);
  return {
    state: options.state ?? "ready",
    close: () => undefined,
    channels: { open: async () => ({ groupId: "g", joined: options.joined ?? true, made: false, skipped: [], ...(options.unnamed && { unnamed: true }) }) },
    names: { wasSealed: async () => options.wasSealed ?? true },
    people: {
      inside: async () => ({ people: [], held: options.held ?? false, removing: 0, dropping: false }),
      waiting: async () => listed,
      approve: async (_: string, userId: string, key: string) => {
        await options.approve?.();
        say(`approve ${userId} ${key}`);
      },
      withdraw: async (_: string, userId: string) => say(`withdraw ${userId}`),
      refuse: async (_: string, userId: string) => {
        // A device that is in no group has nothing to take back, and says so
        if (options.state || options.joined === false) throw new Error("not in the group");
        say(`refuse ${userId}`);
      },
      refused: async (_: string, userId: string) => {
        if (options.state || options.joined === false) throw new Error("not in the group");
        say(`refused ${userId}`);
      },
      carryOut: async (_: string, userId: string) => {
        say(`carryOut ${userId}`);
        return { inside: true };
      },
    },
  } as unknown as E2eeClient;
}

async function show(node: React.ReactNode, lang: Lang = "en") {
  await act(async () => root.render(<I18nProvider lang={lang}>{node}</I18nProvider>));
  await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
}
const settings = (client: E2eeClient, lang: Lang = "en", sealed = true) => show(<DeviceJoinApproval serverId="s1" sealed={sealed} pending={pending} profile="u-me" openDevice={async () => client} />, lang);
const press = async (label: string) => {
  await act(async () => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());
  await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  log = [];
  listed = found;
  answer = { ok: true, status: 200, body: { status: "accepted" } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    log.push(`${init.method} ${url} ${init.body}`);
    return { ok: answer.ok, status: answer.status, json: async () => answer.body };
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe.each(["en", "sv"] as const)("the people who ask to join (%s)", (lang) => {
  const t = dictionary[lang];

  it("are shown by name and by the digits two people can compare, which tell two of the same name apart", async () => {
    await settings(device(), lang);
    expect(text()).toContain(t.letIn.compare);
    expect([...document.querySelectorAll(".identity-line code")].map((n) => n.textContent)).toEqual([EVE, FAY]);
    // Nothing to let in for a person with no identity, who can still be refused
    expect(text()).toContain(t.letIn.noIdentity);
    expect(document.querySelectorAll(".join-request .btn:not(.btn-secondary)")).toHaveLength(2);
    expect(document.querySelectorAll(".join-request .btn-secondary")).toHaveLength(3);
  });

  it("are compared digit by digit: how many there are, where they stand and what a difference means are said", async () => {
    await settings(device(), lang);
    expect(EVE.replaceAll(" ", "")).toHaveLength(20);
    for (const word of lang === "en" ? ["20 digits", "must be the same", "do not let the person in"] : ["20 siffror", "ska vara desamma", "Släpp inte in personen"]) expect(t.letIn.compare).toContain(word);
    for (const block of ["Encryption", "Kryptering"].filter((word) => (word === "Encryption") === (lang === "en"))) expect(t.letIn.compare).toContain(block);
  });

  it("are looked up again when the page is, or on a press, once somebody who had no identity has made one", async () => {
    await settings(device(), lang);
    listed = [...found.slice(0, 2), { ...found[2], key: "key-gus", short: "99999 99999 99999 99999" }];
    const again = [...document.querySelectorAll("button")].find((b) => b.textContent === t.letIn.lookAgain)!;
    await act(async () => again.click());
    await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    expect(document.querySelectorAll(".identity-line code")).toHaveLength(3);
    expect(text()).not.toContain(t.letIn.lookAgain);
    listed = found.slice(0, 1);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    expect(document.querySelectorAll(".identity-line code")).toHaveLength(1);
  });

  it("are let in with one press: the identity on the screen is decided for first, then the server is told, then it is carried out", async () => {
    await settings(device(), lang);
    await press(t.letIn.letInLabel("Alice", FAY));
    expect(log).toEqual(["approve u-fay key-fay", 'POST /api/servers/s1/join-requests/u-fay {"decision":"accept"}', "carryOut u-fay"]);
    expect(text()).toContain(t.letIn.done("Alice"));
    expect(text()).not.toContain(FAY);
    expect(text()).toContain(EVE);
  });
});

describe("a press that does not go through", () => {
  const t = dictionary.en;

  it("is taken back when the server refuses, and the person stays on the list with the reason", async () => {
    answer = { ok: false, status: 409, body: { error: "This person is banned from the server: lift the ban first" } };
    await settings(device());
    await press(t.letIn.letInLabel("Alice", EVE));
    expect(log.at(-1)).toBe("withdraw u-eve");
    expect(text()).toContain("banned");
    expect(text()).toContain(EVE);
  });

  it("lets nobody in and sends nothing when the identity is no longer the one on the screen", async () => {
    await settings(device({ approve: async () => Promise.reject(Object.assign(new Error("changed"), { name: "KeyChangedError" })) }));
    await press(t.letIn.letInLabel("Alice", EVE));
    expect(log).toEqual([]);
    expect(text()).toContain(t.letIn.changedMeanwhile("Alice"));
  });

  it.each([
    ["has no identity of its own", { state: "setup" }, t.letIn.needsIdentity],
    ["is not in the group", { joined: false }, t.letIn.notInGroup],
    ["has nobody's signed word yet on which server the group is of", { unnamed: true as const }, t.letIn.unnamed],
    ["finds somebody it does not know in the group", { held: true }, t.letIn.held],
  ])("is not offered on a device that %s, where a person can still be refused", async (_, options, why) => {
    await settings(device(options));
    expect(text()).toContain(why);
    expect(document.querySelectorAll(".join-request .btn:not(.btn-secondary)")).toHaveLength(0);
    await press(`${t.serverSettings.approvalRefuse} Gus`);
    const post = 'POST /api/servers/s1/join-requests/u-gus {"decision":"refuse"}';
    expect(log).toEqual("state" in options || "joined" in options ? [post] : ["refuse u-gus", post, "refused u-gus"]);
  });

  it.each(["en", "sv"] as const)("is not offered under a readable name where this device has opened a sealed one: it may be another server's (%s)", async (lang) => {
    await settings(device({ wasSealed: true }), lang, false);
    expect(text()).toContain(dictionary[lang].letIn.otherName);
    expect(document.querySelectorAll(".join-request .btn:not(.btn-secondary)")).toHaveLength(0);
    // A server whose names were never sealed has a readable one, and is let into
    await act(async () => root.unmount());
    root = createRoot(host);
    await settings(device({ wasSealed: false }), lang, false);
    expect(document.querySelectorAll(".join-request .btn:not(.btn-secondary)")).toHaveLength(2);
  });
});

describe("who is in the group", () => {
  const t = dictionary.en;
  const user = (id: string, name: string) => ({ id, name, avatarId: null });
  const person = (userId: string | null, state: ShownPerson["state"] = "known"): ShownPerson => ({ userId, key: userId && `key-${userId}`, devices: 1, state, short: null });
  const view = (over: Partial<GroupView> = {}): GroupView => ({ serverId: "s1", viewerId: "me", people: [person("me"), person("bob")], held: false, members: [user("me", "Me"), user("bob", "Bob")], load: async () => [], recognise: async () => undefined, putOut: async () => undefined, ...over });

  it("is said nothing about while the group and the server's list agree", async () => {
    await show(<GroupPeopleNote view={view()} />);
    expect(document.querySelector("[data-group-differs]")).toBeNull();
  });

  it("is said when somebody the server does not list can read, or somebody no approval was seen for", async () => {
    await show(<GroupPeopleNote view={view({ people: [person("me"), person("bob", "unapproved"), person("mallory")] })} />);
    expect(document.querySelector("[data-group-differs]")?.getAttribute("role")).toBe("alert");
    expect(text()).toContain(t.groupPeople.unlisted(1));
    expect(text()).toContain(t.groupPeople.unapproved("Bob"));
    expect(text()).toContain(t.groupPeople.unlistedAdvice);
  });

  it("tells the owner what to do about somebody the member list cannot remove", async () => {
    await show(<GroupPeopleNote owner view={view({ people: [person("me"), person("mallory")] })} />, "sv");
    expect(text()).toContain(dictionary.sv.groupPeople.unlistedAdviceOwner);
    expect(text()).not.toContain(dictionary.sv.groupPeople.unlistedAdvice);
  });

  it("is said to stop the messages while a group that was made anew holds a stranger", async () => {
    await show(<GroupPeopleNote view={view({ held: true, people: [person("me"), person("mallory", "unapproved")] })} />, "sv");
    expect(text()).toContain(dictionary.sv.groupPeople.held);
  });

  it.each([
    ["en", 1],
    ["en", 3],
    ["sv", 1],
    ["sv", 3],
  ] as const)("is said to stop the messages while somebody this person removed can still read (%s, %i)", async (lang, removing) => {
    const s = dictionary[lang].groupPeople;
    await show(<GroupPeopleNote view={view({ removing })} />, lang);
    expect(document.querySelector("[data-group-differs]")?.getAttribute("role")).toBe("alert");
    expect(document.querySelector("[data-group-differs] strong")?.textContent).toBe(s.heldTitle);
    // One line: the list under the members shows nobody who is not on the server's
    expect([...document.querySelectorAll("[data-group-differs] li")].map((li) => li.textContent)).toEqual([s.removing(removing)]);
    if (removing > 1) expect(s.removing(removing)).toContain(String(removing));
    await show(<GroupPeopleNote view={view({ removing: 0 })} />, lang);
    expect(document.querySelector("[data-group-differs]")).toBeNull();
  });

  it("is listed under the members from the device's own tree, with who is missing from it, and an identity can be recognised", async () => {
    const recognised: string[] = [];
    const now = view({
      held: true,
      people: [person("me"), person("mallory", "unapproved"), person(null, "unchecked")],
      load: async () => [{ ...person("me"), short: EVE }, { ...person("mallory", "unapproved"), short: FAY }, person(null, "unchecked")],
      recognise: async (userId, key) => void recognised.push(`${userId} ${key}`),
    });
    function Workspace() {
      useShowGroup(now);
      return null;
    }
    await show(
      <GroupPeopleProvider>
        <Workspace />
        <GroupPeople />
      </GroupPeopleProvider>,
    );
    const block = document.querySelector<HTMLDetailsElement>("[data-group-people]")!;
    expect(block.querySelector("summary")?.textContent?.trim()).toBe(t.groupPeople.title);
    await act(async () => {
      block.open = true;
      block.dispatchEvent(new Event("toggle"));
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    expect([...block.querySelectorAll("li")].map((li) => li.querySelector(".group-person-name")?.textContent)).toEqual([t.members.you, t.groupPeople.notListed, t.groupPeople.nobody]);
    expect(block.textContent).toContain(t.groupPeople.missing("Bob"));
    expect(block.querySelector("[data-compare-first]")?.textContent).toBe(t.groupPeople.recogniseLead);
    await press(t.groupPeople.recogniseLabel(t.groupPeople.notListed, FAY));
    expect(recognised).toEqual(["mallory key-mallory"]);
  });

  it.each(["en", "sv"] as const)("says to compare the digits wherever an identity can be taken as known, a guest's page included (%s)", async (lang) => {
    const s = dictionary[lang].groupPeople;
    for (const word of lang === "en" ? ["20 digits", "Press only if they are the same", "comes from the server"] : ["20 siffror", "Tryck bara om de är desamma", "kommer från servern"]) expect(s.recogniseLead).toContain(word);
    // The button says what the person has done, and not that they know a name
    expect(s.recognise).toMatch(lang === "en" ? /compared the digits/ : /jämfört siffrorna/);
    expect(s.held).toMatch(lang === "en" ? /compared their digits/ : /jämfört siffrorna/);
  });

  it.each(["en", "sv"] as const)("is said to stop the messages while a device this person removed is in it still (%s)", async (lang) => {
    await show(<GroupPeopleNote view={view({ dropping: true })} />, lang);
    expect(document.querySelector("[data-group-differs] strong")?.textContent).toBe(dictionary[lang].groupPeople.heldTitle);
    expect([...document.querySelectorAll("[data-group-differs] li")].map((li) => li.textContent)).toEqual([dictionary[lang].groupPeople.dropping]);
  });

  it("gives an owner the press for a member nobody has let in, over the messages", async () => {
    const letIn = vi.fn(async () => undefined);
    const applicant: Applicant = { userId: "bob", key: "key-bob", short: EVE, changed: true, kind: "member" };
    await show(<PeopleToLetIn applicants={[applicant]} nameOf={() => user("bob", "Bob")} onLetIn={letIn} />);
    expect(text()).toContain(t.letIn.waiting(1));
    expect(text()).toContain(t.letIn.changed);
    await press(t.letIn.letInLabel("Bob", EVE));
    expect(letIn).toHaveBeenCalledExactlyOnceWith(applicant);
  });
});

describe.each(["en", "sv"] as const)("the owner's page after a restart (%s)", (lang) => {
  const t = dictionary[lang];
  const names: Record<string, string> = { bob: "Bob", cay: "Cay", dan: "Dan", ann: "Ann" };
  const nameOf = (id: string) => ({ id, name: names[id], avatarId: null });
  const met = (userId: string, short: string): Applicant => ({ userId, key: `key-${userId}`, short, changed: false, kind: "member", before: true });
  const [bob, cay] = [met("bob", EVE), met("cay", FAY)];
  const dan: Applicant = { userId: "dan", key: "key-dan", short: "99999 88888 77777 66666", changed: false, kind: "member" };

  it("shows the people the device met before with their identities, says to compare each, and lets in one at a time", async () => {
    const one = vi.fn(async () => undefined);
    await show(<PeopleToLetIn applicants={[dan, bob, cay]} nameOf={nameOf} onLetIn={one} />, lang);
    expect(document.querySelector<HTMLDetailsElement>("[data-people-to-let-in]")!.open).toBe(true);
    expect(text()).toContain(t.letIn.beforeLead);
    // How to compare is said over everybody, those from before included
    expect([...document.querySelectorAll("[data-people-to-let-in] > p")].map((p) => p.textContent)).toEqual([t.letIn.compare, t.letIn.beforeLead]);
    expect(t.letIn.beforeLead).toMatch(lang === "en" ? /compare the digits with each of them too/ : /Jämför därför siffrorna med var och en av dem också/);
    expect([...document.querySelectorAll("[data-applicant]")].map((n) => n.getAttribute("data-applicant"))).toEqual(["bob", "cay", "dan"]);
    // As many presses as there are people: none of them takes several along
    expect(document.querySelectorAll("[data-people-to-let-in] button")).toHaveLength(3);
    expect(document.querySelector('[data-applicant="bob"]')!.textContent).toContain(t.letIn.kinds.before);
    expect(document.querySelector('[data-applicant="bob"] .identity-line code')!.textContent).toBe(EVE);
    await press(t.letIn.letInLabel("Cay", FAY));
    expect(one).toHaveBeenCalledExactlyOnceWith(cay);
  });

  it("says when it did not work, and can be pressed again", async () => {
    await show(<PeopleToLetIn applicants={[bob]} nameOf={nameOf} onLetIn={async () => Promise.reject(new Error("offline"))} />, lang);
    await press(t.letIn.letInLabel("Bob", EVE));
    expect(document.querySelector("[data-people-to-let-in] [role=alert]")!.textContent).toBe(t.serverSettings.approvalFailed);
    expect(document.querySelector<HTMLButtonElement>("[data-people-to-let-in] button")!.disabled).toBe(false);
  });

  it("is a moderator's block on the owner: their digits, how to compare them, and a press that confirms that identity", async () => {
    const owner: Applicant = { userId: "ann", key: "key-ann", short: EVE, changed: false, kind: "owner" };
    let fails = true;
    const confirm = vi.fn(async () => {
      if (fails) throw new Error("changed");
    });
    await show(<ConfirmOwner applicant={null} nameOf={nameOf} onConfirm={confirm} />, lang);
    expect(document.querySelector("[data-confirm-owner]")).toBeNull();
    await show(<ConfirmOwner applicant={owner} nameOf={nameOf} onConfirm={confirm} />, lang);
    const block = document.querySelector("[data-confirm-owner]")!;
    expect(block.querySelector("summary")!.textContent).toBe(t.letIn.ownerTitle("Ann"));
    for (const words of [t.letIn.ownerWhy("Ann"), t.letIn.ownerCompare("Ann")]) expect(block.textContent).toContain(words);
    expect(block.querySelector(".identity-line code")!.textContent).toBe(EVE);
    // It is not the press that lets somebody in
    expect(block.querySelector(".join-request .btn")!.textContent).toBe(t.letIn.confirmOwner);
    await press(t.letIn.confirmOwnerLabel("Ann", EVE));
    expect(block.querySelector("[role=alert]")!.textContent).toBe(t.serverSettings.approvalFailed);
    fails = false;
    await press(t.letIn.confirmOwnerLabel("Ann", EVE));
    expect(block.querySelector("[role=alert]")).toBeNull();
    expect(confirm.mock.calls).toEqual([[owner], [owner]]);
  });
});
