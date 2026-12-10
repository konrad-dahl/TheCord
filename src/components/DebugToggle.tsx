"use client";

import { useDebug } from "@/contexts/DebugContext";
import { useEffect, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";

export default function DebugToggle() {
  const { isDebug, toggleDebug } = useDebug();
  const { t } = useI18n();
  const [mounted, setMounted] = useState(false);

  // Prevent hydration mismatch - only render after mount
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  if (!mounted) {
    return null;
  }

  return (
    <div className="debug-toggle-container">
      <label className="debug-toggle-label">
        <span className="debug-toggle-text">
          {t.debug.toggle}
          <small>{t.debug.toggleHint}</small>
        </span>
        <button
          onClick={toggleDebug}
          className={`switch ${isDebug ? "active" : ""}`}
          role="switch"
          aria-checked={isDebug}
          aria-label={t.debug.toggle}
        >
          <span className="switch-knob" />
        </button>
      </label>
    </div>
  );
}
