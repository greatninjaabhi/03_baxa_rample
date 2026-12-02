"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { isActive, TABS } from "./nav-config";

/** The five tabs (a bottom bar on phones). "My videos" shows how many need the owner. */
export function TopNav({ needsYou = 0 }: { needsYou?: number }) {
  const path = usePathname() ?? "";
  return (
    <nav className="topnav" aria-label="Main">
      {TABS.map((t) => {
        const active = isActive(path, t.match);
        const count = t.href === "/drafts" ? needsYou : 0;
        return (
          <Link key={t.href} href={t.href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
            {t.label}
            {count > 0 && <span className="nav-count" aria-label={`${count} need${count === 1 ? "s" : ""} you`}>{count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
