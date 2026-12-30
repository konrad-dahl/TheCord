// The one press that lets a person into a server on end-to-end encryption, and what the members see of who is in: the list in the
// settings (DeviceJoinApproval), the notes over the messages and the panel under the member list (GroupPeople). The device is a
// stand-in that writes down what it is asked, in order; what it decides is tested in e2ee-admission.test.ts.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GroupPeople, { GroupPeopleNote, GroupPeopleProvider, PeopleToLetIn, useShowGroup, type GroupView } from "@/components/chat/GroupPeople";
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
let answer: { ok: boolean; status: number; body: unknown };

function device(options: { state?: string; joined?: boolean; approve?: () => Promise<void> } = {}) {
  const say = (line: string) => void log.push(line);
  return {
    state: options.state ?? "ready",
    close: () => undefined,
    channels: { open: async () => ({ groupId: "g", joined: options.joined ?? true, made: false, skipped: [] }) },
    people: {
      waiting: async () => found,
      approve: async (_: string, userId: string, key: string) => {
        await options.approve?.();
        say(`approve ${userId} ${key}`);
      },
      withdraw: async (_: string, userId: string) => say(`withdraw ${userId}`),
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
const settings = (client: E2eeClient, lang: Lang = "en") => show(<DeviceJoinApproval serverId="s1" pending={pending} profile="u-me" openDevice={async () => client} />, lang);
const press = async (label: string) => {
  await act(async () => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());
  await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  log = [];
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
  ])("is not offered on a device that %s, where a person can still be refused", async (_, options, why) => {
    await settings(device(options));
    expect(text()).toContain(why);
    expect(document.querySelectorAll(".join-request .btn:not(.btn-secondary)")).toHaveLength(0);
    await press(`${t.serverSettings.approvalRefuse} Gus`);
    expect(log).toEqual(['POST /api/servers/s1/join-requests/u-gus {"decision":"refuse"}']);
  });
});

describe("who is in the group", () => {
  const t = dictionary.en;
  const user = (id: string, name: string) => ({ id, name, avatarId: null });
  const person = (userId: string | null, state: ShownPerson["state"] = "known"): ShownPerson => ({ userId, key: userId && `key-${userId}`, devices: 1, state, short: null });
  const view = (over: Partial<GroupView> = {}): GroupView => ({ viewerId: "me", people: [person("me"), person("bob")], held: false, members: [user("me", "Me"), user("bob", "Bob")], load: async () => [], recognise: async () => undefined, ...over });

  it("is said nothing about while the group and the server's list agree", async () => {
    await show(<GroupPeopleNote view={view()} />);
    expect(document.querySelector("[data-group-differs]")).toBeNull();
  });

  it("is said when somebody the server does not list can read, or somebody no approval was seen for", async () => {
    await show(<GroupPeopleNote view={view({ people: [person("me"), person("bob", "unapproved"), person("mallory")] })} />);
    expect(document.querySelector("[data-group-differs]")?.getAttribute("role")).toBe("alert");
    expect(text()).toContain(t.groupPeople.unlisted(1));
    expect(text()).toContain(t.groupPeople.unapproved("Bob"));
  });

  it("is said to stop the messages while a group that was made anew holds a stranger", async () => {
    await show(<GroupPeopleNote view={view({ held: true, people: [person("me"), person("mallory", "unapproved")] })} />, "sv");
    expect(text()).toContain(dictionary.sv.groupPeople.held);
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
    expect(block.querySelector("summary")?.textContent).toBe(t.groupPeople.title(2));
    await act(async () => {
      block.open = true;
      block.dispatchEvent(new Event("toggle"));
    });
    await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    expect([...block.querySelectorAll("li")].map((li) => li.querySelector(".group-person-name")?.textContent)).toEqual([t.members.you, t.groupPeople.notListed, t.groupPeople.nobody]);
    expect(block.textContent).toContain(t.groupPeople.missing("Bob"));
    await press(t.groupPeople.recogniseLabel(t.groupPeople.notListed, FAY));
    expect(recognised).toEqual(["mallory key-mallory"]);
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
