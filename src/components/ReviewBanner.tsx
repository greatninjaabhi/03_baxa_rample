"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** Shown on every page while a video has a major problem waiting in the review queue. */
export function ReviewBanner({ count }: { count: number }) {
  const path = usePathname() ?? "";
  if (count <= 0 || path.startsWith("/staff/review")) return null;
  return (
    <div className="review-banner" role="alert">
      <div>
        <strong>{count === 1 ? "A video has a problem" : `${count} videos have a problem`} and is stopped.</strong>
        <div className="small">It will not finish until someone looks at it.</div>
      </div>
      <Link href="/staff/review" className="btn">See what went wrong →</Link>
    </div>
  );
}
