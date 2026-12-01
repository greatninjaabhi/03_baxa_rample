import Link from "next/link";
import { SECTIONS, type SectionId } from "./nav-config";

/**
 * Page frame: breadcrumb, title and header actions, then the page body.
 * The section's tabs live in the top bar (NavLinks.tsx).
 */
export function Page({
  section,
  crumbs,
  title,
  actions,
  wide,
  children,
}: {
  section: SectionId;
  /** Which tab this page is; the top bar works it out from the URL, so this is informational. */
  active?: string;
  crumbs?: (string | { label: string; href: string })[];
  title: React.ReactNode;
  actions?: React.ReactNode;
  wide?: boolean;
  children: React.ReactNode;
}) {
  const s = SECTIONS[section];
  const trail = crumbs ?? [s.label];
  return (
    <div className="page">
      <div className="page-main">
        <div className="page-head">
          <div>
            <div className="crumbs">
              {trail.map((c, i) => (
                <span key={i}>
                  {i > 0 && " / "}
                  {typeof c === "string" ? c : <Link href={c.href}>{c.label}</Link>}
                </span>
              ))}
            </div>
            <h1>{title}</h1>
          </div>
          {actions && <div className="page-actions">{actions}</div>}
        </div>
        <div className={wide ? "page-body wide" : "page-body"}>{children}</div>
      </div>
    </div>
  );
}
