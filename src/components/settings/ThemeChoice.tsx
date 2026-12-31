"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { GROUND, type Theme } from "@/site/theme";

type Choice = Theme | "device";

/** Keeps the choice in this browser, for this address and the chat's under it; "device" takes the cookie away. */
function remember(choice: Choice) {
  const host = window.location.hostname;
  // A cookie for the main address and every address below it, which is where the chat is. A bare name (localhost) takes no domain.
  const rest = `; Path=/; SameSite=Lax${host.includes(".") && !/^[\d.]+$/.test(host) ? `; Domain=${host}` : ""}${window.location.protocol === "https:" ? "; Secure" : ""}`;
  document.cookie = `theme=${choice === "device" ? "" : choice}; Max-Age=${choice === "device" ? 0 : 400 * 24 * 60 * 60}${rest}`;
}

/** The browser's own bar follows at once too; a page that is loaded later has it from the server (viewportFor). */
function paintBar(choice: Choice) {
  const device: Theme = window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  for (const bar of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) bar.content = GROUND[choice === "device" ? device : choice];
}

/** Light, dark or as the device says. It changes at once and is remembered in this browser only. */
export default function ThemeChoice({ initial }: { initial: Theme | null }) {
  const { t } = useI18n();
  const [choice, setChoice] = useState<Choice>(initial ?? "device");

  const pick = (next: Choice) => {
    setChoice(next);
    remember(next);
    paintBar(next);
    if (next === "device") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", next);
  };

  return (
    <fieldset className="theme-choice">
      <legend className="sr-only">{t.settings.lookTitle}</legend>
      {(["device", "light", "dark"] as const).map((option) => (
        <label key={option} className="theme-option">
          <input type="radio" name="theme" value={option} checked={choice === option} onChange={() => pick(option)} />
          {/* A small conversation in the colours of the version; the device's own is half of each */}
          <span className={`theme-sample is-${option}`} aria-hidden="true">
            <span className="theme-sample-row tint-6" />
            <span className="theme-sample-row tint-0" />
            <span className="theme-sample-row tint-4" />
          </span>
          <span className="theme-option-name">{t.settings.looks[option]}</span>
        </label>
      ))}
    </fieldset>
  );
}
