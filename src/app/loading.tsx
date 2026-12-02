import { ProgressBar, Spinner } from "@/components/Progress";

/** Shown while any page loads. */
export default function Loading() {
  return (
    <div className="page-loading" role="status" aria-live="polite">
      <Spinner size={36} />
      <div>Loading…</div>
      <ProgressBar label="Loading the page" />
    </div>
  );
}
