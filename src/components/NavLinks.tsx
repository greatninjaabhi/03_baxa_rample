"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "./Icon";
import { isActive, RAIL, TOP_TABS } from "./nav-config";

/** Top bar tabs (Figma: Dashboard / Meeting / Users / Analysis, mapped to the app's areas). */
export function TopNav() {
  const path = usePathname() ?? "";
  return (
    <nav className="topnav" aria-label="Main">
      {TOP_TABS.map((t) => {
        const active = isActive(path, t.match);
        return (
          <Link key={t.href} href={t.href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Left icon rail. */
export function Rail({ reviewCount = 0 }: { reviewCount?: number }) {
  const path = usePathname() ?? "";
  return (
    <nav className="rail" aria-label="Sections">
      {RAIL.map((r) => {
        const active = isActive(path, r.match);
        return (
          <Link key={r.href} href={r.href} className={active ? "active" : undefined} title={r.label} aria-label={r.label} aria-current={active ? "page" : undefined}>
            <Icon name={r.icon} />
            {r.href === "/staff/review" && reviewCount > 0 && <span className="dot" aria-hidden="true" />}
          </Link>
        );
      })}
    </nav>
  );
}
