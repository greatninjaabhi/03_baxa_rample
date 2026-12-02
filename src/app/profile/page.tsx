import { MusicSettingsCard } from "@/components/MusicSettingsCard";
import Link from "next/link";
import { CaptionDesigner } from "@/components/CaptionDesigner";
import { ServicesEditor } from "@/components/ServicesEditor";
import { normalizeCaptionStyle } from "@/lib/core/caption-style";
import { normalizeCaptionPrefs } from "@/lib/core/caption-prefs";
import { deriveCta } from "@/lib/core/brief";
import { daysText, shortAddress } from "@/lib/core/details";
import { photoEligibility } from "@/lib/core/automation-rules";
import { getAssets, getLibraryStatus, liveConnection } from "@/lib/server/repo";
import { normalizeVoice, VETTED_VOICES, VOICE_STYLE_LABEL, VOICE_STYLE_ORDER } from "@/lib/server/voice/settings";
import { elevenLabsConfigured } from "@/lib/server/voice/elevenlabs";
import { Flash } from "@/components/Flash";
import { Submit } from "@/components/Submit";
import { isPromotionValid } from "@/lib/core/facts";
import { WEEKDAYS } from "@/lib/core/vocab";
import { requireUser } from "@/lib/server/auth";
import { config } from "@/lib/server/config";
import { todayIso } from "@/lib/server/db";
import { getBusiness, getPromotions } from "@/lib/server/repo";
import { thumbUrl } from "@/lib/server/views";
import { Page } from "@/components/Page";
import { Form } from "@/components/Form";

const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** My business: a setup checklist, then your details, deals, and (optional) look and voice. */
export default async function MyBusiness({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [b, promos, assets, lib, conn] = await Promise.all([getBusiness(businessId), getPromotions(businessId), getAssets(businessId), getLibraryStatus(businessId), liveConnection(businessId)]);
  const today = todayIso();
  const style = normalizeCaptionStyle(b.caption_style);
  const prefs = normalizeCaptionPrefs(b.caption_prefs);
  const voice = normalizeVoice(b.voice);
  const activePromo = promos.find((p) => isPromotionValid(p, today));
  const photo = assets.find((a) => photoEligibility(a).eligible && ["workstation", "finished_work", "products", "interior_wide"].includes(a.area ?? "")) ?? assets.find((a) => photoEligibility(a).eligible);
  const samples = {
    offer: activePromo ? activePromo.offer_text : b.services[0]?.price ? `${b.services[0].name} · $${b.services[0].price}` : null,
    cta: deriveCta(b),
    address: b.address ? shortAddress(b.address) : "",
    hours: b.hours || daysText(activePromo?.valid_days ?? []),
    line: "Fresh cuts, sharp lines, and a chair waiting for you this week.",
  };
  const connected = conn?.status === "connected" || config.socialMode === "mock";
  const steps = [
    { label: "Your details", href: "#basics", done: Boolean(b.name && b.business_type) },
    { label: "What you sell & prices", href: "#basics", done: b.services.some((s) => s.name) },
    { label: "Deals & specials", href: "#promotions", done: Boolean(activePromo) },
    { label: "Photos", href: "/onboarding", done: lib.meetsMinimum },
    { label: "Instagram", href: "/marketing#instagram", done: connected },
  ];
  const pct = Math.round((100 * steps.filter((s) => s.done).length) / steps.length);
  const current = promos.filter((p) => p.status === "active" && (!p.end_date || p.end_date >= today));
  const past = promos.filter((p) => !current.includes(p));

  const basics = (
    <Form action="saveProfileAction" className="card stack" id="basics" key="basics">
      <h2 style={{ margin: 0 }}>Your details</h2>
      <div className="two">
        <div><label htmlFor="name">Business name</label><input id="name" name="name" type="text" defaultValue={b.name} required /></div>
        <div><label htmlFor="business_type">What kind of business</label><input id="business_type" name="business_type" type="text" defaultValue={b.business_type} placeholder="barbershop, bakery, yoga studio…" required /></div>
        <div><label htmlFor="address">Address</label><input id="address" name="address" type="text" defaultValue={b.address} /></div>
        <div><label htmlFor="phone">Phone (optional)</label><input id="phone" name="phone" type="tel" defaultValue={b.phone} placeholder="(512) 555-0134" /></div>
        <div><label htmlFor="hours">Opening hours (optional)</label><input id="hours" name="hours" type="text" defaultValue={b.hours} placeholder="Tue to Sat, 9am to 7pm" /></div>
        <div><label htmlFor="booking_link">Booking link (optional)</label><input id="booking_link" name="booking_link" type="url" defaultValue={b.booking_link} placeholder="https://" /></div>
      </div>
      <div>
        <label>What you sell, with prices</label>
        <ServicesEditor initial={b.services} />
      </div>
      <details>
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>More about your business <span className="muted small">(customers, tone, what videos ask people to do, colors, logo)</span></summary>
        <div className="stack" style={{ marginTop: 14 }}>
          <div className="two">
            <div><label htmlFor="audience">Your customers</label><input id="audience" name="audience" type="text" defaultValue={b.audience} placeholder="local families, office workers nearby…" /></div>
            <div><label htmlFor="tone">How you sound</label><input id="tone" name="tone" type="text" defaultValue={b.tone} placeholder="friendly, upbeat, calm…" /></div>
          </div>
          <div>
            <label htmlFor="cta_text">What videos ask people to do (optional)</label>
            <input id="cta_text" name="cta_text" type="text" maxLength={90} defaultValue={b.cta_text} placeholder={`Leave blank to use: ${deriveCta({ ...b, cta_text: "" })}`} />
            <p className="small muted">Left blank, Rample uses your booking link, then your phone, then your address. It never adds words like “today”, since a video can post days after it’s made. Any price or time here must also be in your details or a deal.</p>
          </div>
          <div>
            <label htmlFor="extra_facts">Other things videos may say (specialties, parking, awards)</label>
            <textarea id="extra_facts" name="extra_facts" defaultValue={b.extra_facts} placeholder="Free parking behind the shop. Kids’ cuts on Saturdays." />
          </div>
          <div className="two">
            <div><label htmlFor="brand_colors">Brand colors (color codes, optional)</label><input id="brand_colors" name="brand_colors" type="text" defaultValue={b.brand_colors.join(", ")} placeholder="#1a1a1a, #f2c14e" /></div>
            <div>
              <label htmlFor="logo">Logo (shown at the end of each video)</label>
              <input id="logo" name="logo" type="file" accept="image/png,image/jpeg,image/webp" />
              {b.logo_path && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={thumbUrl(b.logo_path)} alt="Current logo" style={{ height: 48, marginTop: 6 }} />
              )}
            </div>
          </div>
        </div>
      </details>
      <div><Submit className="primary lg">Save your details</Submit></div>
    </Form>
  );

  const deals = (
    <section className="card stack" id="promotions" key="deals">
      <h2 style={{ margin: 0 }}>Deals &amp; specials</h2>
      <p className="muted" style={{ margin: 0 }}>Got a special offer? Add it and Rample features it. Offers only ever come from here, and Rample stops mentioning one once it ends.</p>
      {current.length > 0 && (
        <ul className="sched">
          {current.map((p) => {
            const valid = isPromotionValid(p, today);
            return (
              <li key={p.id}>
                <span className={valid ? "dotmark done" : "dotmark"}>{valid ? "✓" : "•"}</span>
                <div style={{ flex: 1 }}>
                  <strong>{p.offer_text}</strong>{p.price && <span className="muted"> · ${p.price}</span>}
                  <div className="small muted">
                    {p.valid_days.length ? p.valid_days.map((d) => d.slice(0, 3)).join(", ") : "Any day"} · {valid ? "running now" : `starts ${fmtDay(p.start_date)}`}{p.end_date ? ` · ends ${fmtDay(p.end_date)}` : " · no end date"}
                  </div>
                </div>
                <Form action="endPromotionAction"><input type="hidden" name="id" value={p.id} /><Submit confirm={`Stop featuring "${p.offer_text}"?`}>End it</Submit></Form>
              </li>
            );
          })}
        </ul>
      )}
      <Form action="addPromotionAction" className="card stack" style={{ background: "var(--surface-2)", margin: 0 }}>
        <h3 style={{ margin: 0 }}>Add a deal</h3>
        <div className="two">
          <div><label htmlFor="offer_text">The deal</label><input id="offer_text" name="offer_text" type="text" placeholder="$25 fades every Tuesday" required /></div>
          <div><label htmlFor="price">Price (optional)</label><input id="price" name="price" type="text" placeholder="25" /></div>
          <div><label htmlFor="start_date">Starts</label><input id="start_date" name="start_date" type="date" defaultValue={today} /></div>
          <div><label htmlFor="end_date">Ends (optional)</label><input id="end_date" name="end_date" type="date" /></div>
        </div>
        <div>
          <label>Which days? <span className="muted small" style={{ fontWeight: 400 }}>(leave all off for any day)</span></label>
          <div className="pills">{WEEKDAYS.map((d) => <label key={d}><input type="checkbox" name={`day_${d}`} /> {d.slice(0, 1).toUpperCase() + d.slice(1, 3)}</label>)}</div>
        </div>
        <div><Submit className="primary">Add this deal</Submit></div>
      </Form>
      {past.length > 0 && (
        <details>
          <summary className="small" style={{ cursor: "pointer" }}>Past deals ({past.length})</summary>
          <ul className="small" style={{ marginTop: 8 }}>
            {past.map((p) => <li key={p.id}>{p.offer_text}{p.price && ` · $${p.price}`} <span className="muted">({p.status === "ended" ? "ended" : "expired"}{p.end_date ? ` ${fmtDay(p.end_date)}` : ""})</span></li>)}
          </ul>
        </details>
      )}
    </section>
  );

  const captions = (
    <Form action="saveTextStyleAction" className="card stack" id="video-text" key="captions">
      <h2 style={{ margin: 0 }}>How the words on your videos look</h2>
      <p className="muted" style={{ margin: 0 }}>Pick a quick look, or choose the font, colors, size, background, where the words go and how they move. The preview shows exactly what your videos will show. Words are added on top of the video, so changing them never re-makes a scene.</p>
      <CaptionDesigner
        initial={style}
        brandColor={b.brand_colors[0] ?? null}
        photoUrl={photo ? thumbUrl(photo.crop_path) : null}
        samples={{ headline: b.name || "Fresh this week", line: samples.line, detail: samples.offer ?? samples.cta }}
        showWhat
      />
      <div><Submit className="primary lg">Save caption style</Submit></div>
    </Form>
  );

  const musicCard = <MusicSettingsCard key="music" businessId={businessId} back="/profile#music" />;

  const look = (
    <details className="more" id="look" key="look">
      <summary>Captions &amp; voice <span className="muted">Optional: Instagram captions, the voice</span></summary>
      <div className="more-body stack">
        <p className="small muted" style={{ margin: 0 }}>Rample’s defaults work well. Change these only if you want something different. They apply to every new video.</p>

        <Form action="saveCaptionPrefsAction" className="card stack" id="caption">
          <h3>Instagram captions</h3>
          <p className="small muted" style={{ margin: 0 }}>The text and hashtags under each video on Instagram, including auto-posting videos.</p>
          <div className="two">
            <label>Length
              <select name="length" defaultValue={prefs.length}>
                <option value="short">Short (about 125 characters)</option>
                <option value="medium">Medium (about 300)</option>
                <option value="long">Long (about 600)</option>
              </select>
            </label>
            <label>Emoji
              <select name="emoji" defaultValue={prefs.emoji}>
                <option value="none">None</option>
                <option value="few">A few</option>
                <option value="many">Many</option>
              </select>
            </label>
            <label>Tone (blank: how you sound)<input name="tone" type="text" defaultValue={prefs.tone} placeholder={b.tone || "friendly"} /></label>
            <label>Sign-off added to every caption<input name="signature" type="text" defaultValue={prefs.signature} placeholder="Walk-ins welcome" maxLength={120} /></label>
            <label>Always use these hashtags (up to 5)<input name="always_hashtags" type="text" defaultValue={prefs.always_hashtags.join(" ")} placeholder="#austinbarber #freshfades" /></label>
            <label>Never use these words (comma separated)<input name="banned" type="text" defaultValue={prefs.banned.join(", ")} placeholder="cheap, best in town" /></label>
          </div>
          <div><Submit>Save caption settings</Submit></div>
        </Form>

        <Form action="saveVoiceAction" className="card stack" id="voice">
          <h3>Voice</h3>
          {!elevenLabsConfigured() && <p className="small alert warn">The natural voices aren’t connected yet (ELEVENLABS_API_KEY), so videos use a basic built-in voice where available. Samples play once they’re connected.</p>}
          <p className="small muted" style={{ margin: 0 }}>The voice that reads every video. A change applies from the next video. To change the voice of one video, open it and use the Advanced editor.</p>
          <div className="stack">
            {VETTED_VOICES.map((v) => (
              <label key={v.id} className="row" style={{ fontWeight: 400 }}>
                <input type="radio" name="voice_id" value={v.id} defaultChecked={voice.voice_id === v.id} />
                <strong>{v.name}</strong> <span className="muted small">{v.description}</span>
                {elevenLabsConfigured() && <audio controls preload="none" src={`/api/voice-sample?voice=${v.id}`} style={{ height: 28 }} />}
              </label>
            ))}
          </div>
          <div className="two">
            <label>Mood of the voice
              <select name="style" defaultValue={voice.style}>
                {VOICE_STYLE_ORDER.map((k) => <option key={k} value={k}>{VOICE_STYLE_LABEL[k].label}: {VOICE_STYLE_LABEL[k].hint.toLowerCase()}</option>)}
              </select>
            </label>
            <label>Speed
              <select name="speed" defaultValue={String(voice.speed)}>
                <option value="0.9">Slower</option>
                <option value="1">Normal</option>
                <option value="1.1">Faster</option>
              </select>
            </label>
            <label>Voiceover
              <select name="mode" defaultValue={voice.mode}>
                <option value="continuous">One voiceover across the whole video</option>
                <option value="per_scene">A separate line for each scene</option>
              </select>
            </label>
          </div>
          <div><Submit>Use this voice</Submit></div>
        </Form>
      </div>
    </details>
  );

  return (
    <Page title="My business" intro="Videos only say what’s written here, so Rample never gets a price, an address or a deal wrong.">
      <Flash searchParams={await searchParams} />
      <div className="setup">
        <aside>
          <div className="card">
            <div className="tag-label">Your setup is {pct}% done</div>
            <div className="progress-bar"><span style={{ width: `${pct}%` }} /></div>
            <ul className="checklist">
              {steps.map((s) => (
                <li key={s.label}>
                  <Link href={s.href} className={s.done ? undefined : "todo-item"}>
                    <span className={s.done ? "dotmark done" : "dotmark"}>{s.done ? "✓" : "•"}</span>{s.label}
                  </Link>
                </li>
              ))}
              <li><Link href="#video-text" className="optional"><span className="dotmark">–</span>Caption style (optional)</Link></li>
              <li><Link href="#music" className="optional"><span className="dotmark">–</span>Music (optional)</Link></li>
              <li><Link href="#look" className="optional"><span className="dotmark">–</span>Instagram captions &amp; voice (optional)</Link></li>
              <li><Link href="/calendar" className="optional"><span className="dotmark">–</span>Holidays &amp; events (optional)</Link></li>
            </ul>
          </div>
        </aside>
        <div>
          {b.name ? [deals, captions, musicCard, basics, look] : [basics, deals, captions, musicCard, look]}
        </div>
      </div>
    </Page>
  );
}
