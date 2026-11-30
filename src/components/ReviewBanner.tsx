"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** Shown on every page while a video has a major problem waiting in the Review tab. */
export function ReviewBanner({ count }: { count: number }) {
  const path = usePathname() ?? "";
  if (count <= 0 || path.startsWith("/staff/review")) return null;
  return (
    <div className="review-banner" role="alert">
      <div>
        <strong>Action needed: {count === 1 ? "1 video has a problem" : `${count} videos have a problem`} that needs you.</strong>
        <div className="small">It will not finish until you deal with it in the Review tab.</div>
      </div>
      <Link href="/staff/review" className="btn">Open the Review tab →</Link>
    </div>
  );
}
