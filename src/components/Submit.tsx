"use client";
import { useRef } from "react";
import { useFormPending } from "./Form";

/** Submit button with a spinner while its own action runs. Other buttons and pages stay usable. */
export function Submit({ children, className, confirm, disabled }: { children: React.ReactNode; className?: string; confirm?: string; disabled?: boolean }) {
  const state = useFormPending();
  const ref = useRef<HTMLButtonElement>(null);
  const mine = Boolean(state?.pending && state.submitter === ref.current);
  return (
    <button ref={ref} type="submit" className={className} disabled={disabled || state?.pending} data-loading={mine ? "" : undefined} aria-busy={mine || undefined} onClick={(e) => { if (confirm && !window.confirm(confirm)) e.preventDefault(); }}>
      {children}
    </button>
  );
}
