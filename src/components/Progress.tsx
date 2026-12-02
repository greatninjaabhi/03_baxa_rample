// Loading indicators used wherever something is loading or updating:
// a spinning circle, a progress bar (filled to a percent, or moving when the
// amount left is unknown), and the notice shown when an update pauses editing.

export function Spinner({ size = 18, label }: { size?: number; label?: string }) {
  return <span className="spinner" style={{ width: size, height: size }} role={label ? "status" : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

/** value 0 to 100 fills the bar; leave it out when the time left is unknown. */
export function ProgressBar({ value, label }: { value?: number | null; label: string }) {
  const known = typeof value === "number" && Number.isFinite(value);
  const pct = known ? Math.max(0, Math.min(100, value)) : undefined;
  return (
    <div className={`progress${known ? "" : " indeterminate"}`} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <span style={known ? { width: `${pct}%` } : undefined} />
    </div>
  );
}

/**
 * Shown while Rample updates a video. Everything else on the page is paused
 * until the update finishes, and this says so plainly.
 */
export function UpdatingNotice({ what = "this video", children }: { what?: string; children?: React.ReactNode }) {
  return (
    <div className="alert busy-notice" role="status" aria-live="polite">
      <div className="busy-head">
        <Spinner size={20} />
        <strong>Rample is updating {what}, so editing is paused.</strong>
      </div>
      <p>
        While the update runs you can&apos;t change anything else here: the buttons and text boxes on this page stay greyed out until it finishes.
        This usually takes a few minutes, and the page refreshes on its own when it&apos;s done.
      </p>
      {children}
      <ProgressBar label="Updating" />
    </div>
  );
}

/** A one-line reminder inside a section whose buttons and boxes are paused by an update. */
export function PausedNote() {
  return <p className="small inline-wait paused-note" role="note"><Spinner size={14} /> Paused while Rample updates this video. You can edit this again when it finishes.</p>;
}
