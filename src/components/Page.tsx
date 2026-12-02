import Link from "next/link";
import type { SectionId } from "./nav-config";

/**
 * Page frame: an optional "back" link, the title and header actions, then the page body.
 * The tabs live in the top bar (NavLinks.tsx).
 */
export function Page({
  crumbs,
  back,
  title,
  intro,
  actions,
  wide,
  children,
}: {
  section?: SectionId;
  active?: string;
  /** Older pages pass crumbs; the last linked one becomes the "back" link. */
  crumbs?: (string | { label: string; href: string })[];
  back?: { label: string; href: string };
  title: React.ReactNode;
  /** One plain sentence under the title. */
  intro?: React.ReactNode;
  actions?: React.ReactNode;
  wide?: boolean;
  children: React.ReactNode;
}) {
  const link = back ?? [...(crumbs ?? [])].reverse().find((c): c is { label: string; href: string } => typeof c !== "string");
  return (
    <div className="page">
      <div className="page-main">
        <div className="page-head">
          <div>
            {link && <div className="crumbs"><Link href={link.href}>← {link.label}</Link></div>}
            <h1>{title}</h1>
          </div>
          {actions && <div className="page-actions">{actions}</div>}
        </div>
        <div className={wide ? "page-body wide" : "page-body"}>
          {intro && <p className="page-intro">{intro}</p>}
          {children}
        </div>
      </div>
    </div>
  );
}
