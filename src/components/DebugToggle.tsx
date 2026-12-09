"use client";

import { useDebug } from "@/contexts/DebugContext";
import { useEffect, useState } from "react";

export default function DebugToggle() {
  const { isDebug, toggleDebug } = useDebug();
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
          Show blocked actions
          <small>Buttons your role does not allow appear, and the server refuses them.</small>
        </span>
        <button
          onClick={toggleDebug}
          className={`switch ${isDebug ? "active" : ""}`}
          role="switch"
          aria-checked={isDebug}
          aria-label="Show blocked actions"
        >
          <span className="switch-knob" />
        </button>
      </label>
    </div>
  );
}
