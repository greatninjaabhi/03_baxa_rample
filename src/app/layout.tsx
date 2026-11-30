import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";
import { NavLinks } from "@/components/NavLinks";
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
              Rample
            </Link>
            {user && <NavLinks reviewCount={reviewCount} />}
            {user && (
              <form action="/api/logout" method="post" className="account">
                <span className="muted small account-email">{user.email}</span>
                <button type="submit" className="ghost">Sign out</button>
              </form>
            )}
          </div>
        </header>
        <main className={user ? undefined : "auth-main"}>
          {user && <ReviewBanner count={reviewCount} />}
          {children}
        </main>
      </body>
    </html>
  );
}
