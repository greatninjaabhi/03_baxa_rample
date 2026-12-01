import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";
import { Icon } from "@/components/Icon";
import { Rail, TopNav } from "@/components/NavLinks";
import { ReviewBanner } from "@/components/ReviewBanner";
import { reviewIssueCount } from "@/lib/server/pipeline/review";
import { currentUser } from "@/lib/server/auth";

export const metadata: Metadata = { title: "Rample Video Studio", description: "Short-form video ads built from your own photos." };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser().catch(() => null);
  const reviewCount = user ? await reviewIssueCount().catch(() => 0) : 0;
  return (
    <html lang="en">
      <body>
        <header className="top">
          <div className="top-inner">
            <Link className="brand" href="/">
              <span className="brand-mark" aria-hidden="true">R</span>
              Rample.ai
            </Link>
            {user && <TopNav />}
            {user && (
              <div className="top-actions">
                <Link href="/dashboard#how" className="icon-btn" title="How it works" aria-label="How it works"><Icon name="help" /></Link>
                <Link href="/staff/review" className="icon-btn" title={reviewCount > 0 ? `${reviewCount} need review` : "Review tab"} aria-label={reviewCount > 0 ? `Review tab, ${reviewCount} need review` : "Review tab"}>
                  <Icon name="bell" />
                  {reviewCount > 0 && <span className="dot">{reviewCount}</span>}
                </Link>
                <Link href="/dashboard" className="btn primary sm"><Icon name="plus" size="sm" /><span className="top-cta-label">New video</span></Link>
                <details className="account-menu">
                  <summary aria-label="Account"><Icon name="chevronDown" /></summary>
                  <div className="account-pop">
                    <div className="muted small">Signed in as</div>
                    <div className="small"><strong>{user.email}</strong></div>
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
            <Rail reviewCount={reviewCount} />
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
