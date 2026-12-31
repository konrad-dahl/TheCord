"use client";

import { useEffect, useId, useState } from "react";
import Icon from "@/components/Icon";
import { useI18n } from "@/i18n/I18nProvider";
import { SOUND_SWITCHES, type CaptureChoice } from "@/lib/voice/capture";

interface SoundSettingsProps {
  choice: CaptureChoice;
  /** The name of the microphone that is open in the call now; null when none is. */
  inUse: string | null;
  onChange: (choice: CaptureChoice) => void;
}

type Microphone = NonNullable<CaptureChoice["microphone"]>;

/** Chromium lists its two standing choices beside the devices they stand for; the first is the list's own "browser's default". */
const STANDING = new Set(["default", "communications"]);

/**
 * The microphones there are, read again when one is plugged in or out and when the call opens one. A browser gives no names before
 * it has given a microphone, and Firefox takes them back when it is closed, so an answer without names leaves the last one standing.
 */
function useMicrophones(inUse: string | null): Microphone[] | null {
  const [microphones, setMicrophones] = useState<Microphone[] | null>(null);
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    let shown = true;
    const read = async () => {
      const devices = await media.enumerateDevices().catch(() => []);
      if (!shown || !devices.some((device) => device.label)) return;
      setMicrophones(devices.filter((device) => device.kind === "audioinput" && device.deviceId && !STANDING.has(device.deviceId)).map(({ deviceId, label }) => ({ id: deviceId, label })));
    };
    void read();
    media.addEventListener("devicechange", read);
    return () => {
      shown = false;
      media.removeEventListener("devicechange", read);
    };
  }, [inUse]);
  return microphones;
}

function Fields({ choice, inUse, onChange }: SoundSettingsProps) {
  const { t } = useI18n();
  const s = t.voice.sound;
  const id = useId();
  const microphones = useMicrophones(inUse);
  const chosen = choice.microphone;
  const there = microphones?.some((one) => one.id === chosen?.id);
  const missing = Boolean(chosen && microphones && !there);
  const status = missing ? s.missing(chosen!.label, inUse) : inUse ? s.inUse(inUse) : microphones ? "" : s.unnamed;

  return (
    <>
      <div className="sound-field">
        <label htmlFor={`${id}-mic`}>{s.microphone}</label>
        <select
          id={`${id}-mic`}
          className="sound-select"
          aria-describedby={`${id}-status`}
          value={chosen?.id ?? ""}
          disabled={!microphones && !chosen}
          onChange={(event) => onChange({ ...choice, microphone: microphones?.find((one) => one.id === event.target.value) ?? null })}
        >
          <option value="">{s.browserDefault}</option>
          {chosen && !there && <option value={chosen.id}>{missing ? s.notConnected(chosen.label) : chosen.label}</option>}
          {microphones?.map((one) => (
            <option key={one.id} value={one.id}>
              {one.label}
            </option>
          ))}
        </select>
        <p id={`${id}-status`} className="voice-note" role="status">
          {status}
        </p>
      </div>
      {SOUND_SWITCHES.map((name) => (
        <label key={name} className="switch-field sound-switch">
          <span>
            {s[name].label}
            <small id={`${id}-${name}`}>{s[name].hint}</small>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={choice[name]}
            aria-label={s[name].label}
            aria-describedby={`${id}-${name}`}
            className={`switch ${choice[name] ? "active" : ""}`}
            onClick={() => onChange({ ...choice, [name]: !choice[name] })}
          >
            <span className="switch-knob" />
          </button>
        </label>
      ))}
      <p className="voice-note">{s.kept}</p>
    </>
  );
}

/** Which microphone the person talks into and what the browser does to its sound, folded away under the call's own buttons. */
export default function SoundSettings(props: SoundSettingsProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const id = useId();

  return (
    <div className="sound-settings">
      <button type="button" className="btn btn-ghost sound-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon name={open ? "chevron-down" : "chevron-right"} />
        <span>{t.voice.sound.title}</span>
      </button>
      <div id={id} className="sound-fields" role="group" aria-label={t.voice.sound.title} hidden={!open}>
        {open && <Fields {...props} />}
      </div>
    </div>
  );
}
