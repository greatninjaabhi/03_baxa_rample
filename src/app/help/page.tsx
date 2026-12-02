import Link from "next/link";
import { Page } from "@/components/Page";
import { requireUser } from "@/lib/server/auth";

/** Plain answers to the questions owners ask most. */
export default async function Help() {
  await requireUser();
  const qa: [string, React.ReactNode][] = [
    ["How do I make a video?", <>Press <Link href="/create">New video</Link>, say what you want to promote, and choose what happens when it is ready. Rample picks the best photos from your library and writes the words from your business info.</>],
    ["How long does it take?", "Usually a few minutes. You can leave the page; the video keeps being made and appears under My videos."],
    ["How do I change a video?", <>Open it and type what you want under “Want to change something?”, for example “make the words bigger”. Rample shows you the change and any cost first. For full control (every scene, the voiceover line by line, text style, redoing one scene), use the <strong>Advanced editor</strong> link on the video. Only what you change is redone.</>],
    ["Will Rample post without asking me?", <>Only if you choose “Post it for me” or turn on auto-posting without “Ask me first”. Videos you change always wait for you. You can turn <Link href="/marketing">Auto-posting</Link> off at any time.</>],
    ["Where do prices and offers come from?", <>Only from <Link href="/profile">My business</Link> and your deals. Rample never makes up a price, an address or an opening time.</>],
    ["Why can’t I make a video yet?", <>Rample needs at least 6 usable photos of your business, from at least 4 different areas. <Link href="/onboarding">Photos</Link> shows exactly which ones are still missing.</>],
    ["Is it labeled as AI?", "Yes. Rample turns on Instagram’s AI-generated label for every post it makes. If you download a video and post it yourself, turn on Instagram’s “AI label” option (or TikTok’s “AI-generated content” setting) when you share it."],
    ["How do I get emails when a video is ready?", <>Add your email under <Link href="/marketing#alerts">Email alerts</Link> (also in the Account menu).</>],
  ];
  return (
    <Page title="Help" intro="Short answers to common questions.">
      <div className="center">
        {qa.map(([q, a]) => (
          <section key={q} className="card">
            <h3>{q}</h3>
            <p className="muted" style={{ margin: 0 }}>{a}</p>
          </section>
        ))}
      </div>
    </Page>
  );
}
