"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Icon from "@/components/Icon";
import ApplicantRow from "@/components/e2ee/ApplicantRow";
import { useI18n } from "@/i18n/I18nProvider";
import type { Applicant, ShownPerson } from "@/lib/e2ee/people";
import type { PublicUser } from "@/lib/public-user";

/** What the workspace knows of a server's encrypted group, for the parts of the page that show it. */
export interface GroupView {
  serverId: string;
  viewerId: string;
  /** Who the device's own tree holds. */
  people: ShownPerson[];
  /** Nothing is sent for now: the group took the place of the one known, and holds somebody the device does not know. */
  held: boolean;
  /** How many people this person removed have a device in the group still: nothing is sent, and no call has this person's sound. */
  removing?: number;
  /** A device of this person's own that they removed is in the group still: the same holds. */
  dropping?: boolean;
  /** The server's list of members, as it was last read. */
  members: PublicUser[];
  /** The same people with the short form of each identity. */
  load(): Promise<ShownPerson[]>;
  /** This person says they know an identity. */
  recognise(userId: string, key: string): Promise<void>;
  /** This person has removed somebody from the server: no approval of theirs counts any more, and their devices are taken out. */
  putOut(userId: string): Promise<void>;
}

const GroupContext = createContext<{ view: GroupView | null; show(view: GroupView | null): void; putOut(serverId: string, userId: string): void } | null>(null);

/** Around a server's page: the workspace, which holds the device, says who is in the group, and the member panel shows it. */
export function GroupPeopleProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState<GroupView | null>(null);
  // Removals pressed while the page had no group open (it was opening, or going over to another): the device hears of them when it has
  const kept = useRef<{ serverId: string; userId: string }[]>([]);
  const show = useCallback((next: GroupView | null) => {
    setView(next);
    if (!next) return;
    const now = kept.current.filter((k) => k.serverId === next.serverId);
    kept.current = kept.current.filter((k) => k.serverId !== next.serverId);
    for (const { userId } of now) void next.putOut(userId);
  }, []);
  const putOut = useCallback(
    (serverId: string, userId: string) => {
      if (view?.serverId === serverId) void view.putOut(userId);
      else kept.current.push({ serverId, userId });
    },
    [view],
  );
  const value = useMemo(() => ({ view, show, putOut }), [view, show, putOut]);
  return <GroupContext.Provider value={value}>{children}</GroupContext.Provider>;
}

/** Hands the panel what the workspace knows, for as long as the workspace is there. */
export function useShowGroup(view: GroupView | null): void {
  const show = useContext(GroupContext)?.show;
  useEffect(() => {
    show?.(view);
    return () => show?.(null);
  }, [show, view]);
}

/** What the member list tells the device when this person has removed somebody: at once, or as soon as the page has the group open. */
export function usePutOut(serverId: string): (userId: string) => void {
  const putOut = useContext(GroupContext)?.putOut;
  return (userId) => putOut?.(serverId, userId);
}

/** The people in the group who are not what the page would lead one to believe: off the server's list, or let in by nobody this device knows of. */
export function oddOnes(view: Pick<GroupView, "people" | "members" | "viewerId">): ShownPerson[] {
  return view.people.filter((p) => p.userId !== view.viewerId && (p.state !== "known" || !view.members.some((m) => m.id === p.userId)));
}

/** Over the messages while the group and the server's list differ, or while nothing can be sent because of who is in the group. */
export function GroupPeopleNote({ view, owner = false }: { view: Pick<GroupView, "people" | "held" | "removing" | "dropping" | "members" | "viewerId">; owner?: boolean }) {
  const { t } = useI18n();
  const s = t.groupPeople;
  const odd = oddOnes(view);
  const removing = view.removing ?? 0;
  if (odd.length === 0 && !view.held && !removing && !view.dropping) return null;
  const nameOf = (p: ShownPerson) => view.members.find((m) => m.id === p.userId)?.name;
  const unlisted = odd.filter((p) => !nameOf(p)).length;
  const names = (changed: boolean) => odd.filter((p) => nameOf(p) && (p.state === "changed") === changed).map(nameOf).join(", ");
  return (
    <div className="build-warning build-warning-grave" role="alert" data-group-differs>
      <strong>{view.held || removing || view.dropping ? s.heldTitle : s.differsTitle}</strong>
      <ul>
        {removing > 0 && <li>{s.removing(removing)}</li>}
        {view.dropping && <li>{s.dropping}</li>}
        {view.held && <li>{s.held}</li>}
        {unlisted > 0 && (
          <li>
            {s.unlisted(unlisted)} {owner ? s.unlistedAdviceOwner : s.unlistedAdvice}
          </li>
        )}
        {names(false) && <li>{s.unapproved(names(false))}</li>}
        {names(true) && <li>{s.changed(names(true))}</li>}
        {(odd.length > 0 || view.held) && <li>{s.seeWho}</li>}
      </ul>
    </div>
  );
}

/**
 * For an owner or a moderator, over the messages: the members nobody has let into the group, each with the one press that does. After a
 * restart that is everybody: those this device met in the group before stand first. Nobody is let in along with others: each has digits to
 * compare, whether the device knows them or not. Somebody in the group whom the server leaves off its list is not offered here: there is
 * no name to approve, and `GroupPeopleNote` says it.
 */
export function PeopleToLetIn({ applicants, nameOf, onLetIn }: { applicants: Applicant[]; nameOf: (userId: string) => PublicUser; onLetIn: (applicant: Applicant) => Promise<void> }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (applicants.length === 0) return null;
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(false);
    try {
      await work();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const before = applicants.filter((a) => a.before && a.key);
  const others = applicants.filter((a) => !before.includes(a));
  const list = (people: Applicant[]) => (
    <ul className="join-requests">
      {people.map((a) => (
        <ApplicantRow key={a.userId} userId={a.userId} name={nameOf(a.userId).name} avatarId={nameOf(a.userId).avatarId ?? null} applicant={a} busy={busy} onLetIn={() => void run(() => onLetIn(a))} />
      ))}
    </ul>
  );
  return (
    <details className="build-warning" data-people-to-let-in open={before.length > 0 || undefined}>
      <summary>{t.letIn.waiting(applicants.length)}</summary>
      <p>{t.letIn.compare}</p>
      {before.length > 0 && (
        <>
          <p>{t.letIn.beforeLead}</p>
          {list(before)}
        </>
      )}
      {others.length > 0 && list(others)}
      {error && (
        <p className="inline-error" role="alert">
          {t.serverSettings.approvalFailed}
        </p>
      )}
    </details>
  );
}

/**
 * For a moderator, over the messages, while their device only found the server's owner in the group: the owner's identity, to compare
 * with them, and the press that has this device act on what they approve.
 */
export function ConfirmOwner({ applicant, nameOf, onConfirm }: { applicant: Applicant | null; nameOf: (userId: string) => PublicUser; onConfirm: (applicant: Applicant) => Promise<void> }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!applicant) return null;
  const { name, avatarId } = nameOf(applicant.userId);
  const confirmOwner = async () => {
    setBusy(true);
    setError(false);
    try {
      await onConfirm(applicant);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="build-warning" data-confirm-owner>
      <summary>{t.letIn.ownerTitle(name)}</summary>
      <p>{t.letIn.ownerWhy(name)}</p>
      <p>{t.letIn.ownerCompare(name)}</p>
      <ul className="join-requests">
        <ApplicantRow userId={applicant.userId} name={name} avatarId={avatarId ?? null} applicant={applicant} busy={busy} onLetIn={() => void confirmOwner()} />
      </ul>
      {error && (
        <p className="inline-error" role="alert">
          {t.serverSettings.approvalFailed}
        </p>
      )}
    </details>
  );
}

/**
 * Under the member list: who can really read the server's messages, from this device's own tree. The list above it is the server's.
 * The short identities are worked out when the block is opened.
 */
export default function GroupPeople() {
  const { t } = useI18n();
  const s = t.groupPeople;
  const view = useContext(GroupContext)?.view ?? null;
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<{ of: GroupView; people: ShownPerson[] } | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!open || !view) return;
    let current = true;
    view.load().then(
      (people) => current && setShown({ of: view, people }),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [open, view]);

  if (!view || view.people.length === 0) return null;
  const people = shown?.of === view ? shown.people : view.people;
  const inside = new Set(view.people.map((p) => p.userId));
  const missing = view.members.filter((m) => m.id !== view.viewerId && !inside.has(m.id)).map((m) => m.name);
  // Only where it changes something: messages that are held back, or an identity this device does not take
  const askable = (p: ShownPerson) => p.userId !== view.viewerId && !!p.userId && !!p.key && !!p.short && (p.state === "changed" || (view.held && p.state === "unapproved"));
  const recognise = async (p: ShownPerson) => {
    setError(false);
    try {
      await view.recognise(p.userId!, p.key!);
    } catch {
      setError(true);
    }
  };
  return (
    <details className="group-people" data-group-people onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <Icon name="lock" size={14} /> {s.title}
      </summary>
      <p>{s.lead}</p>
      {people.some(askable) && <p data-compare-first>{s.recogniseLead}</p>}
      <ul>
        {people.map((p) => {
          const own = p.userId === view.viewerId;
          const member = view.members.find((m) => m.id === p.userId);
          const name = own ? t.members.you : p.userId === null ? s.nobody : (member?.name ?? s.notListed);
          const said = own ? null : p.state !== "known" ? s.states[p.state] : member ? null : s.notListedWhy;
          return (
            <li key={`${p.userId}/${p.key}`} data-group-person={p.userId ?? ""}>
              <span className="group-person-name">{name}</span>
              {p.short && <code>{p.short}</code>}
              {p.devices > 1 && <span className="blocked-meta">{s.devices(p.devices)}</span>}
              {said && <span className="group-person-odd">{said}</span>}
              {askable(p) && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void recognise(p)} aria-label={s.recogniseLabel(name, p.short!)}>
                  {s.recognise}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {missing.length > 0 && <p>{s.missing(missing.join(", "))}</p>}
      {error && (
        <p className="inline-error" role="alert">
          {t.serverSettings.approvalFailed}
        </p>
      )}
    </details>
  );
}
