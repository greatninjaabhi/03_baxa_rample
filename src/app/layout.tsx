import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";
import { Icon } from "@/components/Icon";
import { TopNav } from "@/components/NavLinks";
import { ReviewBanner } from "@/components/ReviewBanner";
import { TEAM_LINKS } from "@/components/nav-config";
import { reviewIssueCount } from "@/lib/server/pipeline/review";
import { currentUser } from "@/lib/server/auth";
import { businessIdForUser } from "@/lib/server/accounts";
import { needsYou } from "@/lib/server/studio";

export const metadata: Metadata = { title: "Rample Video Studio", description: "Short-form video ads built from your own photos." };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser().catch(() => null);
  const reviewCount = user ? await reviewIssueCount().catch(() => 0) : 0;
  const waiting = user ? await businessIdForUser(user.id).then(needsYou).then((x) => x.length).catch(() => 0) : 0;
  return (
    <html lang="en">
      <body>
        <header className="top">
          <div className="top-inner">
            <Link className="brand" href="/">
              <span className="brand-mark" aria-hidden="true">R</span>
              Rample.ai
            </Link>
            {user && <TopNav needsYou={waiting} />}
            {user && (
              <div className="top-actions">
                <Link href="/help" className="top-help">? Help</Link>
                {reviewCount > 0 && (
                  <Link href="/staff/review" className="icon-btn top-bell" title={`${reviewCount} need review`} aria-label={`Review queue, ${reviewCount} need review`}>
                    <Icon name="bell" />
                    <span className="dot">{reviewCount}</span>
                  </Link>
                )}
                <Link href="/create" className="btn primary sm"><Icon name="plus" size="sm" /><span className="top-cta-label">New video</span></Link>
                <details className="account-menu">
                  <summary aria-label="Account and settings"><span className="acct-label">Account</span> <Icon name="chevronDown" size="sm" /></summary>
                  <div className="account-pop">
                    <div className="muted small">Signed in as</div>
                    <div className="small"><strong>{user.email}</strong></div>
                    <div className="menu-head">Settings</div>
                    <Link className="menu-link" href="/marketing#alerts">Email alerts</Link>
                    <Link className="menu-link" href="/marketing#instagram">Instagram connection</Link>
                    <Link className="menu-link" href="/calendar">Holidays &amp; events</Link>
                    <Link className="menu-link" href="/help">Help</Link>
                    <div className="menu-head">Rample team tools</div>
                    {TEAM_LINKS.map((l) => (
                      <Link key={l.href} className="menu-link" href={l.href}>
                        {l.label}{l.href === "/staff/review" && reviewCount > 0 ? ` (${reviewCount})` : ""}
                      </Link>
                    ))}
                    <form action="/api/logout" method="post" className="account">
                      <button type="submit" className="block">Sign out</button>
                    </form>
                  </div>
                </details>
              </div>
            )}
          </div>
        </header>
        {user ? (
          <div className="shell">
            <main>
              <ReviewBanner count={reviewCount} />
              {children}
            </main>
          </div>
        ) : (
          <main className="auth-main">{children}</main>
        )}
      </body>
    </html>
  );
}
