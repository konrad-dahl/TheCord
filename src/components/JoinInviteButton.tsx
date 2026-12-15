"use client";

import { useFormStatus } from "react-dom";

/** The submit button of the invite card: it waits while the join is on its way, so a second press adds nobody twice. */
export default function JoinInviteButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="btn" disabled={pending}>
      {label}
    </button>
  );
}
