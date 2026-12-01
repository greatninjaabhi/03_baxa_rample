import Link from "next/link";
import { reviewIssueCount } from "@/lib/server/pipeline/review";
import { SECTIONS, type SectionId } from "./nav-config";

/**
 * Page frame from the Figma: section sub-nav (e.g. Create / Draft / Posted),
 * breadcrumb, title and header actions, then the page body.
 */
export async function Page({
  section,
  active,
  crumbs,
  title,
  actions,
  wide,
  children,
}: {
  section: SectionId;
  active?: string;
  crumbs?: (string | { label: string; href: string })[];
  title: React.ReactNode;
  actions?: React.ReactNode;
  wide?: boolean;
  children: React.ReactNode;
}) {
  const s = SECTIONS[section];
  const reviewCount = section === "team" ? await reviewIssueCount().catch(() => 0) : 0;
  const trail = crumbs ?? [s.label];
  return (
    <div className="page">
      <nav className="subnav" aria-label={s.label}>
        <div className="subnav-label">{s.label}</div>
        {s.items.map((i) => (
          <Link key={i.id} href={i.href} className={i.id === active ? "active" : undefined} aria-current={i.id === active ? "page" : undefined}>
            {i.label}
            {i.id === "review" && reviewCount > 0 && <span className="nav-count" aria-label={`${reviewCount} need${reviewCount === 1 ? "s" : ""} review`}>{reviewCount}</span>}
          </Link>
        ))}
      </nav>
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
