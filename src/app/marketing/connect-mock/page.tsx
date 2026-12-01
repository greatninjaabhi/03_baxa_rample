import { Page } from "@/components/Page";
import { requireUser } from "@/lib/server/auth";

// Stand-in for Instagram's OAuth screen when no Meta app is configured (SOCIAL_MODE=mock).
export default async function ConnectMock({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await requireUser();
  const { state } = await searchParams;
  return (
    <Page section="marketing" active="automatic" crumbs={["Marketing"]} title="Connect Instagram (demo)">
    <div style={{ maxWidth: 460 }}>
      <p className="muted">No Meta app is configured, so this demo connection stands in for Instagram&apos;s sign-in. Nothing is posted to a real account.</p>
      <form action="/api/instagram/callback" method="get" className="card stack">
        <input type="hidden" name="state" value={state ?? ""} />
        <div><label htmlFor="code">Instagram username</label><input id="code" name="code" type="text" defaultValue="my_business" required /></div>
        <button type="submit" className="primary">Connect as a professional account</button>
      </form>
      <form action="/api/instagram/callback" method="get" className="card stack">
        <input type="hidden" name="state" value={state ?? ""} />
        <input type="hidden" name="code" value="personal:me" />
        <button type="submit">Try a personal account (shows the switch instructions)</button>
      </form>
    </div>
    </Page>
  );
}
