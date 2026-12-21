import type { ReactNode } from "react";

/** The marks the second-factor screens share. They are drawn from the page's colours and carry no meaning of their own, so they are hidden from screen readers. */
export function ShieldIcon() {
  return (
    <svg className="sf-icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 3 5 6v5.5c0 4.2 2.8 7.6 7 9.5 4.2-1.9 7-5.3 7-9.5V6l-7-3Z" />
      <path d="m9.25 12 2 2 3.5-4" />
    </svg>
  );
}

export function KeyIcon() {
  return (
    <svg className="sf-btn-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="8" cy="15" r="4" />
      <path d="m11 12 8-8m-3 3 3 3m-6-1 2 2" />
    </svg>
  );
}

/**
 * The head of a second-factor screen: the mark, the title and one line of explanation. The title is a heading of the
 * level the screen needs (the page's h1, or the h2 of a dialog).
 */
export function FactorHead({ as: Heading = "h1", id, title, lead }: { as?: "h1" | "h2"; id?: string; title: string; lead?: ReactNode }) {
  return (
    <header className="sf-head">
      <span className="sf-mark">
        <ShieldIcon />
      </span>
      <Heading id={id} className="sf-title">
        {title}
      </Heading>
      {lead && <p className="sf-lead">{lead}</p>}
    </header>
  );
}

/** "Step 1 of 2" with a bar per step, filled up to the current one. */
export function FactorSteps({ current, total, label }: { current: number; total: number; label: string }) {
  return (
    <div className="sf-steps">
      <p className="sf-steps-label">{label}</p>
      <div className="sf-steps-bars" aria-hidden="true">
        {Array.from({ length: total }, (_, index) => (
          <span key={index} className="sf-steps-bar" data-done={index < current ? "" : undefined} />
        ))}
      </div>
    </div>
  );
}

/** A thin rule with a word in the middle, between two ways of doing the same step. */
export function FactorDivider({ children }: { children: ReactNode }) {
  return (
    <div className="sf-divider" role="separator">
      <span>{children}</span>
    </div>
  );
}
