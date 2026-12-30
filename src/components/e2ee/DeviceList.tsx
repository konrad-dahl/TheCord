"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import type { OwnDevice } from "@/lib/e2ee/engine";
import type { DevicesClient } from "./types";

/**
 * The person's devices, in the Encryption block of the messages page, and the way to remove one that is lost or no longer used
 * (`revokeDevice`). This device is marked and has no button. Removing asks first. The list is read when `refresh` changes (the block
 * was opened, a device was added) and after a removal: nothing here asks on a timer.
 */
export default function DeviceList({ client, refresh }: { client: DevicesClient; refresh: number }) {
  const { t } = useI18n();
  const s = t.e2ee;
  const [devices, setDevices] = useState<OwnDevice[] | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [again, setAgain] = useState(0);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<{ pending: number } | null>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const heading = useRef<HTMLHeadingElement>(null);
  const kept = useRef<string | null>(null);
  const [identity, setIdentity] = useState<string | null>(null);

  // What the person reads out to whoever lets them into a server
  useEffect(() => {
    let current = true;
    client.people.mine().then(
      (mine) => current && setIdentity(mine),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [client]);

  useEffect(() => {
    let current = true;
    client.devices().then(
      (list) => {
        if (!current) return;
        setDevices(list);
        setReadFailed(false);
      },
      () => current && setReadFailed(true),
    );
    return () => {
      current = false;
    };
  }, [client, refresh, again]);

  // The question takes the focus from the button that opened it, and gives it back (the button is on again once the question is gone)
  useEffect(() => {
    if (asking) return confirm.current?.focus();
    if (kept.current) buttons.current.get(kept.current)?.focus();
    kept.current = null;
  }, [asking]);

  const keep = (deviceId: string) => {
    kept.current = deviceId;
    setAsking(null);
  };

  const remove = async (deviceId: string) => {
    setBusy(true);
    setError(null);
    setRemoved(null);
    try {
      const result = await client.revokeDevice(deviceId);
      setRemoved(result);
      setDevices((list) => list?.filter((d) => d.deviceId !== deviceId) ?? null);
      setAsking(null);
      heading.current?.focus();
    } catch {
      setError(s.devicesRemoveFailed);
    } finally {
      setBusy(false);
      setAgain((n) => n + 1);
    }
  };

  const when = (at: string) => new Date(at).toLocaleString(t.dateLocale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

  return (
    <div className="factor-form" data-device-list>
      {identity && (
        <>
          <h3 className="settings-subheading">{t.letIn.mine}</h3>
          <p className="settings-lead">{t.letIn.mineLead}</p>
          <p className="e2ee-digits" data-own-identity>
            <code>{identity}</code>
          </p>
        </>
      )}
      <h3 className="settings-subheading" ref={heading} tabIndex={-1}>
        {s.devicesTitle}
      </h3>
      <p className="settings-lead">{s.devicesLead}</p>

      {readFailed && (
        <>
          <p className="inline-error" role="alert">
            {s.devicesReadFailed}
          </p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAgain((n) => n + 1)}>
            {s.devicesTryAgain}
          </button>
        </>
      )}

      {devices && (
        <ul className="device-list">
          {devices.map((device) => {
            const short = device.deviceId.slice(0, 8);
            return (
              <li key={device.deviceId}>
                <div className="device-row">
                  <span className="device-name">
                    <strong>{device.current ? s.devicesThis : s.devicesDevice(short)}</strong>
                    {device.addedAt && <span className="factor-hint">{s.devicesAdded(when(device.addedAt))}</span>}
                  </span>
                  {!device.current && (
                    <button
                      ref={(el) => {
                        if (el) buttons.current.set(device.deviceId, el);
                        else buttons.current.delete(device.deviceId);
                      }}
                      type="button"
                      className="btn btn-ghost btn-danger-quiet btn-sm"
                      aria-expanded={asking === device.deviceId}
                      aria-label={`${s.devicesRemove}: ${s.devicesDevice(short)}`}
                      onClick={() => {
                        setAsking(device.deviceId);
                        setError(null);
                        setRemoved(null);
                      }}
                      disabled={busy || asking === device.deviceId}
                    >
                      {s.devicesRemove}
                    </button>
                  )}
                </div>
                {asking === device.deviceId && (
                  <div className="device-confirm" role="group" aria-label={s.devicesAsk(short)}>
                    <p className="settings-lead">{s.devicesAsk(short)}</p>
                    <p className="settings-lead" data-if-stolen>
                      {s.devicesStolen}
                    </p>
                    <div className="factor-actions">
                      <button ref={confirm} type="button" className="btn btn-danger btn-sm" onClick={() => void remove(device.deviceId)} disabled={busy}>
                        {s.devicesConfirm}
                      </button>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => keep(device.deviceId)} disabled={busy}>
                        {s.devicesKeep}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {removed && (
        <p className="factor-notice" role="status">
          {s.devicesRemoved}
          {removed.pending > 0 && ` ${s.devicesPending(removed.pending)}`}
        </p>
      )}
    </div>
  );
}
