import { addPromotionAction, endPromotionAction, saveProfileAction } from "../actions";
import { Flash } from "@/components/Flash";
import { Submit } from "@/components/Submit";
import { isPromotionValid } from "@/lib/core/facts";
import { WEEKDAYS } from "@/lib/core/vocab";
import { requireUser } from "@/lib/server/auth";
import { todayIso } from "@/lib/server/db";
import { getBusiness, getPromotions } from "@/lib/server/repo";
import { thumbUrl } from "@/lib/server/views";

export default async function Profile({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [b, promos] = await Promise.all([getBusiness(businessId), getPromotions(businessId)]);
  const today = todayIso();
  return (
    <>
      <h1>Business profile</h1>
      <p className="muted">Videos and captions only state facts from here and from your active promotions. Rample never invents prices, hours, or offers.</p>
      <Flash searchParams={await searchParams} />
      <form action={saveProfileAction} className="card stack">
        <div className="two">
          <div><label htmlFor="name">Business name</label><input id="name" name="name" type="text" defaultValue={b.name} required /></div>
          <div><label htmlFor="business_type">Business type</label><input id="business_type" name="business_type" type="text" defaultValue={b.business_type} placeholder="barbershop, bakery, yoga studio…" required /></div>
          <div><label htmlFor="audience">Audience</label><input id="audience" name="audience" type="text" defaultValue={b.audience} placeholder="local families, office workers nearby…" /></div>
          <div><label htmlFor="tone">Tone</label><input id="tone" name="tone" type="text" defaultValue={b.tone} placeholder="friendly, upbeat, calm…" /></div>
          <div><label htmlFor="address">Address</label><input id="address" name="address" type="text" defaultValue={b.address} /></div>
          <div><label htmlFor="booking_link">Booking link</label><input id="booking_link" name="booking_link" type="url" defaultValue={b.booking_link} placeholder="https://" /></div>
        </div>
        <div>
          <label htmlFor="services">Services and prices (one per line: Service | price)</label>
          <textarea id="services" name="services" defaultValue={b.services.map((x) => `${x.name} | ${x.price}`).join("\n")} placeholder={"Fade | 30\nBeard trim | 15"} />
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
      </form>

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
                  <td>{p.status === "active" && <form action={endPromotionAction}><input type="hidden" name="id" value={p.id} /><Submit>End</Submit></form>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <form action={addPromotionAction} className="stack" style={{ marginTop: 12 }}>
          <div className="two">
            <div><label htmlFor="offer_text">Offer</label><input id="offer_text" name="offer_text" type="text" placeholder="$25 fades every Tuesday" required /></div>
            <div><label htmlFor="price">Price</label><input id="price" name="price" type="text" placeholder="25" /></div>
            <div><label htmlFor="start_date">Start date</label><input id="start_date" name="start_date" type="date" defaultValue={today} /></div>
            <div><label htmlFor="end_date">End date</label><input id="end_date" name="end_date" type="date" /></div>
          </div>
          <div className="row small">Valid days: {WEEKDAYS.map((d) => <label key={d} className="row" style={{ fontWeight: 400 }}><input type="checkbox" name={`day_${d}`} /> {d.slice(0, 3)}</label>)}</div>
          <Submit>Add promotion</Submit>
        </form>
      </div>

    </>
  );
}
