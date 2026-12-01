import { TextStyleForm } from "@/components/TextStyleForm";
import { ServicesEditor } from "@/components/ServicesEditor";
import { normalizeCaptionStyle } from "@/lib/core/caption-style";
import { normalizeCaptionPrefs } from "@/lib/core/caption-prefs";
import { deriveCta } from "@/lib/core/brief";
import { daysText, shortAddress } from "@/lib/core/details";
import { photoEligibility } from "@/lib/core/automation-rules";
import { getAssets } from "@/lib/server/repo";
import { normalizeVoice, VETTED_VOICES, VOICE_STYLES } from "@/lib/server/voice/settings";
import { elevenLabsConfigured } from "@/lib/server/voice/elevenlabs";
import { Flash } from "@/components/Flash";
import { Submit } from "@/components/Submit";
import { isPromotionValid } from "@/lib/core/facts";
import { WEEKDAYS } from "@/lib/core/vocab";
import { requireUser } from "@/lib/server/auth";
import { todayIso } from "@/lib/server/db";
import { getBusiness, getPromotions } from "@/lib/server/repo";
import { thumbUrl } from "@/lib/server/views";
import { Page } from "@/components/Page";
import { Form } from "@/components/Form";

export default async function Profile({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [b, promos, assets] = await Promise.all([getBusiness(businessId), getPromotions(businessId), getAssets(businessId)]);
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
  return (
    <Page section="library" active="profile" crumbs={["Library"]} title="Business profile">
      <p className="muted">Videos and captions only state facts from here and from your active promotions. Rample never invents prices, hours, or offers.</p>
      <Flash searchParams={await searchParams} />
      <Form action="saveProfileAction" className="card stack">
        <div className="two">
          <div><label htmlFor="name">Business name</label><input id="name" name="name" type="text" defaultValue={b.name} required /></div>
          <div><label htmlFor="business_type">Business type</label><input id="business_type" name="business_type" type="text" defaultValue={b.business_type} placeholder="barbershop, bakery, yoga studio…" required /></div>
          <div><label htmlFor="audience">Audience</label><input id="audience" name="audience" type="text" defaultValue={b.audience} placeholder="local families, office workers nearby…" /></div>
          <div><label htmlFor="tone">Tone</label><input id="tone" name="tone" type="text" defaultValue={b.tone} placeholder="friendly, upbeat, calm…" /></div>
          <div><label htmlFor="address">Address</label><input id="address" name="address" type="text" defaultValue={b.address} /></div>
          <div><label htmlFor="booking_link">Booking link</label><input id="booking_link" name="booking_link" type="url" defaultValue={b.booking_link} placeholder="https://" /></div>
          <div><label htmlFor="phone">Phone (optional)</label><input id="phone" name="phone" type="tel" defaultValue={b.phone} placeholder="(512) 555-0134" /></div>
          <div><label htmlFor="hours">Hours (optional)</label><input id="hours" name="hours" type="text" defaultValue={b.hours} placeholder="Tue to Sat, 9am to 7pm" /></div>
        </div>
        <div>
          <label htmlFor="cta_text">Call to action (optional)</label>
          <input id="cta_text" name="cta_text" type="text" maxLength={90} defaultValue={b.cta_text} placeholder={`Leave blank to use: ${deriveCta({ ...b, cta_text: "" })}`} />
          <p className="small muted">Without one, Rample uses your booking link, then your phone, then your address. It never adds words like &quot;today&quot;, since a video can post days after it is made. Prices or times you write here must come from your profile or a promotion.</p>
        </div>
        <div>
          <label>Services and prices</label>
          <ServicesEditor initial={b.services} />
        </div>
        <div>
          <label htmlFor="extra_facts">Other facts videos may state (hours, specialties)</label>
          <textarea id="extra_facts" name="extra_facts" defaultValue={b.extra_facts} placeholder="Open 9am to 7pm, Tuesday to Saturday." />
        </div>
        <div className="two">
          <div><label htmlFor="brand_colors">Brand colors (hex)</label><input id="brand_colors" name="brand_colors" type="text" defaultValue={b.brand_colors.join(", ")} placeholder="#1a1a1a, #f2c14e" /></div>
          <div>
            <label htmlFor="logo">Logo (shown on the end card)</label>
            <input id="logo" name="logo" type="file" accept="image/png,image/jpeg,image/webp" />
            {b.logo_path && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumbUrl(b.logo_path)} alt="Current logo" style={{ height: 48, marginTop: 6 }} />
            )}
          </div>
        </div>
        <Submit className="primary">Save profile</Submit>
      </Form>

      <h2>Video text, caption and voice</h2>
      <TextStyleForm action="saveTextStyleAction" initial={style} brandColor={b.brand_colors[0] ?? null} photoUrl={photo ? thumbUrl(photo.crop_path) : null} samples={samples} />

      <Form action="saveCaptionPrefsAction" className="card stack" id="caption">
        <h3>Post caption</h3>
        <p className="small muted">The text and hashtags under the video on Instagram. These apply to every new caption, including automatic posts.</p>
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
          <label>Tone (blank: your profile tone)<input name="tone" type="text" defaultValue={prefs.tone} placeholder={b.tone || "friendly"} /></label>
          <label>Signature line (added to every caption)<input name="signature" type="text" defaultValue={prefs.signature} placeholder="Walk-ins welcome" maxLength={120} /></label>
          <label>Always include these hashtags (up to 5)<input name="always_hashtags" type="text" defaultValue={prefs.always_hashtags.join(" ")} placeholder="#austinbarber #freshfades" /></label>
          <label>Never use these words or phrases (comma separated)<input name="banned" type="text" defaultValue={prefs.banned.join(", ")} placeholder="cheap, best in town" /></label>
        </div>
        <Submit>Save caption preferences</Submit>
      </Form>

      <Form action="saveVoiceAction" className="card stack" id="voice">
        <h3>Voice</h3>
        {!elevenLabsConfigured() && <p className="small alert warn">ElevenLabs is not connected yet (ELEVENLABS_API_KEY), so videos use the basic built-in voice where the server has one. Samples play once it is connected.</p>}
        <p className="small muted">The voiceover in every video. A change applies from the next video.</p>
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
          <label>Style
            <select name="style" defaultValue={voice.style}>
              {Object.keys(VOICE_STYLES).map((k) => <option key={k} value={k}>{k}</option>)}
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
        <Submit>Use this voice</Submit>
      </Form>

      <h2 id="promotions">Active promotions</h2>
      <p className="muted">Offers in videos come only from here. Expired or ended promotions are never used.</p>
      <div className="card">
        {promos.length === 0 && <p className="muted">No promotions yet. Without one, Rample proposes non-offer videos only.</p>}
        <table>
          <tbody>
            {promos.map((p) => {
              const valid = isPromotionValid(p, today);
              return (
                <tr key={p.id}>
                  <td>{p.offer_text}{p.price && <span className="muted"> · ${p.price}</span>}</td>
                  <td className="small">{p.valid_days.length ? p.valid_days.join(", ") : "any day"}</td>
                  <td className="small">{p.start_date} → {p.end_date ?? "no end date"}</td>
                  <td><span className={valid ? "badge good" : "badge"}>{valid ? "active" : p.status === "ended" ? "ended" : p.start_date > today ? "scheduled" : "expired"}</span></td>
                  <td>{p.status === "active" && <Form action="endPromotionAction"><input type="hidden" name="id" value={p.id} /><Submit>End</Submit></Form>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <Form action="addPromotionAction" className="stack" style={{ marginTop: 12 }}>
          <div className="two">
            <div><label htmlFor="offer_text">Offer</label><input id="offer_text" name="offer_text" type="text" placeholder="$25 fades every Tuesday" required /></div>
            <div><label htmlFor="price">Price</label><input id="price" name="price" type="text" placeholder="25" /></div>
            <div><label htmlFor="start_date">Start date</label><input id="start_date" name="start_date" type="date" defaultValue={today} /></div>
            <div><label htmlFor="end_date">End date</label><input id="end_date" name="end_date" type="date" /></div>
          </div>
          <div className="row small">Valid days: {WEEKDAYS.map((d) => <label key={d} className="row" style={{ fontWeight: 400 }}><input type="checkbox" name={`day_${d}`} /> {d.slice(0, 3)}</label>)}</div>
          <Submit>Add promotion</Submit>
        </Form>
      </div>

    </Page>
  );
}
