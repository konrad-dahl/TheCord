"use client";

import { useCallback, useEffect, useState } from "react";
import LocalTime from "@/components/LocalTime";
import ApplicantRow from "@/components/e2ee/ApplicantRow";
import E2eeProvider, { useE2ee } from "@/components/e2ee/E2eeProvider";
import type { OpenDevice } from "@/components/e2ee/E2eeProvider";
import { useI18n } from "@/i18n/I18nProvider";
import type { Applicant } from "@/lib/e2ee/people";
import { LetInRefused, letPersonIn } from "@/lib/let-in";
import type { PendingPerson } from "./JoinApproval";

/**
 * The people waiting to join a server on end-to-end encryption, on the page that runs the encryption. Every join is decided here, so
 * there is no switch. Each person is shown with the short form of the identity their devices answer for, and one press lets exactly
 * that identity in: into the server and into its encrypted group (lib/let-in.ts). Refusing takes back what this
 * device had decided for them, and works without a device as well. `sealed` says that the page has
 * the server's name sealed: where it has a readable one and this device has opened a sealed one, the name at the top may be another
 * server's, and nobody is let in.
 */
export default function DeviceJoinApproval({ serverId, sealed, pending, profile, openDevice }: { serverId: string; sealed: boolean; pending: PendingPerson[]; profile: string; openDevice: OpenDevice }) {
  // Nobody waits: no device is opened for the page
  if (pending.length === 0) return <Waiting serverId={serverId} sealed={sealed} pending={pending} />;
  return (
    <E2eeProvider enabled profile={profile} open={() => openDevice(profile)}>
      <Waiting serverId={serverId} sealed={sealed} pending={pending} />
    </E2eeProvider>
  );
}

function Waiting({ serverId, sealed, pending }: { serverId: string; sealed: boolean; pending: PendingPerson[] }) {
  const { t, err } = useI18n();
  const s = t.serverSettings;
  const phase = useE2ee();
  const client = phase?.kind === "open" ? phase.client : null;
  const [waiting, setWaiting] = useState(pending);
  const [applicants, setApplicants] = useState<Applicant[] | null>(null);
  // Why nobody can be let in from this page now
  const [blocked, setBlocked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const look = useCallback(async () => {
    if (!client) return;
    try {
      if (client.state !== "ready") return setBlocked(t.letIn.needsIdentity);
      if (!sealed && (await client.names.wasSealed(serverId))) return setBlocked(t.letIn.otherName);
      const opened = await client.channels.open(serverId);
      if (!opened.joined) return setBlocked(t.letIn.notInGroup);
      if (opened.unnamed) return setBlocked(t.letIn.unnamed);
      if ((await client.people.inside(serverId)).held) return setBlocked(t.letIn.held);
      setApplicants(await client.people.waiting(serverId, { requests: pending.map((p) => p.userId) }));
      setBlocked(null);
    } catch (failure) {
      if ((failure as Error)?.message === "closed") return;
      console.error("Failed to look up the people who ask to join:", failure);
      setBlocked(t.letIn.failed);
    }
  }, [client, serverId, sealed, pending, t]);

  useEffect(() => {
    // The device answers, an external system: the state is set after the await
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void look();
  }, [look]);
  // Nothing tells this page that somebody who waits has set up encryption since: it looks again when the person comes back to it
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible") void look();
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [look]);

  const decide = (person: PendingPerson, decision: "accept" | "refuse") =>
    fetch(`/api/servers/${serverId}/join-requests/${encodeURIComponent(person.userId)}`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision }) });

  const act = async (person: PendingPerson, work: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const said = await work();
      setWaiting((list) => list.filter((entry) => entry.userId !== person.userId));
      setDone(said);
    } catch (failure) {
      if (failure instanceof LetInRefused) setError(failure.message ? err(failure.message) : s.approvalFailed);
      else if ((failure as Error)?.name === "KeyChangedError") {
        // Not the identity that was on the screen any more: it is shown again, and nobody was let in
        setError(t.letIn.changedMeanwhile(person.name));
        await look();
      } else setError(s.approvalFailed);
    } finally {
      setBusy(false);
    }
  };
  const letIn = (person: PendingPerson, applicant: Applicant) =>
    act(person, async () => {
      const { inside } = await letPersonIn({ people: client!.people, serverId, applicant, accept: () => decide(person, "accept") });
      return inside ? t.letIn.done(person.name) : t.letIn.later(person.name);
    });
  const refuse = (person: PendingPerson) =>
    act(person, async () => {
      // A press the server failed after has left a decision on this device, which would let them in later. Where this page has no use of the
      // device it has made none, and refusing goes on without it
      const taken = client?.people.refuse(serverId, person.userId);
      await (applicants && !blocked ? taken : taken?.catch(() => undefined));
      const answer = await decide(person, "refuse");
      if (!answer.ok) throw new LetInRefused(String(((await answer.json().catch(() => ({}))) as { error?: string }).error ?? ""));
      const out = client?.people.refused(serverId, person.userId);
      await (applicants && !blocked ? out : out?.catch(() => undefined));
      return t.letIn.refused(person.name);
    });

  const unavailable = phase?.kind === "failed" ? t.letIn.failed : blocked;
  return (
    <div className="settings-body">
      <p className="settings-lead">{t.letIn.lead}</p>
      <p className="audit-empty" role="status">
        {s.approvalPending(waiting.length)}
      </p>
      {waiting.length > 0 && (
        <>
          <p className="settings-lead">{t.letIn.compare}</p>
          {unavailable && (
            <p className="inline-error" role="alert">
              {unavailable}
            </p>
          )}
          {!unavailable && !applicants && <p role="status">{t.letIn.looking}</p>}
          <ul className="join-requests" aria-label={s.approvalList}>
            {waiting.map((person) => {
              const applicant = (!unavailable && applicants?.find((a) => a.userId === person.userId)) || null;
              return (
                <ApplicantRow key={person.userId} userId={person.userId} name={person.name} avatarId={person.avatarId} meta={<LocalTime iso={person.requestedAt} />} applicant={applicant} busy={busy} onLetIn={() => void letIn(person, applicant!)}>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refuse(person)} disabled={busy || phase?.kind === "starting"} aria-label={`${s.approvalRefuse} ${person.name}`}>
                    {s.approvalRefuse}
                  </button>
                </ApplicantRow>
              );
            })}
          </ul>
          {!unavailable && waiting.some((person) => applicants?.some((a) => a.userId === person.userId && !a.key)) && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void look()} disabled={busy}>
              {t.letIn.lookAgain}
            </button>
          )}
        </>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="factor-notice" role="status">
          {done}
        </p>
      )}
    </div>
  );
}
