"use client";
import Link from "next/link";
import { Fragment } from "react";
import { usePathname } from "next/navigation";
import { isActive, SECTIONS, TOP_GROUPS } from "./nav-config";

/** Top bar tabs: every section's pages in one row, grouped by section. */
export function TopNav({ reviewCount = 0 }: { reviewCount?: number }) {
  const path = usePathname() ?? "";
  return (
    <nav className="topnav" aria-label="Main">
      {TOP_GROUPS.map((g, gi) => (
        <Fragment key={g.section}>
          {gi > 0 && <span className="topnav-sep" aria-hidden="true" />}
          {g.tabs.map((t) => {
            const active = isActive(path, t.match);
            const count = t.href === "/staff/review" ? reviewCount : 0;
            return (
              <Link key={t.href} href={t.href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined} title={`${SECTIONS[g.section].label}: ${t.label}`}>
                {t.label}
                {count > 0 && <span className="nav-count" aria-label={`${count} need${count === 1 ? "s" : ""} review`}>{count}</span>}
              </Link>
            );
          })}
        </Fragment>
      ))}
    </nav>
  );
}
