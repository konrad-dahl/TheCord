"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import type { HistoryClient } from "./types";

type Phase = "idle" | "asked" | "waiting" | "taken";
type OpenRequest = { id: string; deviceId: string; at: number };
type Count = { conversations: number; messages: number };

/**
 * The history of a person's own devices, in the Encryption block of the messages page. A device that was added later reads nothing from
 * before it joined; here it asks (`dm.requestHistory`) and says where that stands: asked, waiting, taken in. A device that holds the
 * history lists each open request by the new device's short id and the time it asked, and sends it when the person approves
 * (`dm.approveHistory`). Nothing here asks on a timer: the page's stream tells the workspace that something was stored in the group of
 * the person's own devices, and `refresh` changes then; the new device takes the bundle in (`dm.receiveHistory`) on that same read.
 * `onTaken` runs once a bundle was taken in, so the page can read the list again.
 */
export default function DeviceHistory({ client, refresh, onTaken }: { client: HistoryClient; refresh: number; onTaken?: () => void }) {
  const { t } = useI18n();
  const s = t.e2ee;
  const [phase, setPhase] = useState<Phase>("idle");
  const [taken, setTaken] = useState<Count | null>(null);
  const [requests, setRequests] = useState<OpenRequest[]>([]);
  const [sent, setSent] = useState<Count | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sentError, setSentError] = useState<string | null>(null);
  const live = useRef(true);
  const onTakenRef = useRef(onTaken);
  useEffect(() => {
    onTakenRef.current = onTaken;
  });

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // Read what the group of the person's own devices holds: the requests to answer, and an answer to this device's own request
  useEffect(() => {
    let current = true;
    void (async () => {
      const list = await client.dm.historyRequests().catch(() => null);
      if (current && list) setRequests(list);
      const got = await client.dm.receiveHistory().catch(() => "failed" as const);
      if (!current) return;
      if (got === "failed") {
        setPhase("idle");
        setError(s.historyTakeFailed);
      } else if (got.imported) {
        setTaken({ conversations: got.conversations, messages: got.messages });
        setPhase("taken");
        setError(null);
        onTakenRef.current?.();
      } else {
        setPhase((p) => (p === "asked" ? "waiting" : p));
      }
    })();
    return () => {
      current = false;
    };
  }, [client, refresh, s.historyTakeFailed]);

  const ask = useCallback(async () => {
    setBusy("ask");
    setError(null);
    setTaken(null);
    try {
      await client.dm.requestHistory();
      if (live.current) setPhase("asked");
    } catch {
      if (live.current) setError(s.historyAskFailed);
    } finally {
      if (live.current) setBusy(null);
    }
  }, [client, s.historyAskFailed]);

  const approve = async (id: string) => {
    setBusy(id);
    setSentError(null);
    setSent(null);
    try {
      const result = await client.dm.approveHistory(id);
      if (!live.current) return;
      setSent({ conversations: result.conversations, messages: result.messages });
      setRequests((list) => list.filter((r) => r.id !== id));
    } catch {
      if (live.current) setSentError(s.historyApproveFailed);
    } finally {
      if (live.current) setBusy(null);
    }
  };

  const when = (at: number) => new Date(at).toLocaleString(t.dateLocale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  return (
    <div className="factor-form" data-device-history>
      <h3 className="settings-subheading">{s.historyTitle}</h3>
      <p className="settings-lead">{s.historyLead}</p>

      {phase === "idle" && (
        <button type="button" className="btn btn-sm" onClick={ask} disabled={busy !== null}>
          {s.historyAsk}
        </button>
      )}
      {phase === "asked" && (
        <p className="factor-notice" role="status">
          {s.historyAsked}
        </p>
      )}
      {phase === "waiting" && (
        <p className="factor-notice" role="status">
          {s.historyWaiting}
        </p>
      )}
      {phase === "taken" && taken && (
        <p className="factor-notice" role="status">
          {s.historyTaken(taken.conversations, taken.messages)}
        </p>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}

      {requests.length > 0 && (
        <div data-history-requests>
          <p className="settings-lead">{s.historyRequestsLead}</p>
          <ul className="factor-list">
            {requests.map((request) => (
              <li key={request.id}>
                <span>{s.historyRequest(request.deviceId.slice(0, 8), when(request.at))}</span>{" "}
                <button type="button" className="btn btn-sm" onClick={() => void approve(request.id)} disabled={busy !== null}>
                  {s.historyApprove}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {sent && (
        <p className="factor-notice" role="status">
          {s.historyApproved(sent.conversations, sent.messages)}
        </p>
      )}
      {sentError && (
        <p className="inline-error" role="alert">
          {sentError}
        </p>
      )}
    </div>
  );
}
