"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const STUDIO = [
  { href: "/dashboard", label: "Content Studio", match: ["/dashboard", "/projects"] },
  { href: "/marketing", label: "Marketing" },
  { href: "/calendar", label: "Calendar" },
  { href: "/onboarding", label: "Photo library" },
  { href: "/profile", label: "Business profile" },
];
const TEAM = [
  { href: "/staff/review", label: "Review" },
  { href: "/staff/registry", label: "Models" },
  { href: "/staff/ops", label: "Ops" },
];

export function NavLinks({ reviewCount = 0 }: { reviewCount?: number }) {
  const path = usePathname() ?? "";
  const link = (l: { href: string; label: string; match?: string[] }) => {
    const active = (l.match ?? [l.href]).some((m) => path === m || path.startsWith(`${m}/`));
    return (
      <Link key={l.href} href={l.href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
        {l.label}
        {l.href === "/staff/review" && reviewCount > 0 && (
          <span className="nav-count" aria-label={`${reviewCount} need${reviewCount === 1 ? "s" : ""} review`}>{reviewCount}</span>
        )}
      </Link>
    );
  };
  return (
    <nav aria-label="Main">
      {STUDIO.map(link)}
      <span className="nav-sep" aria-hidden="true" />
      {TEAM.map(link)}
    </nav>
  );
}
