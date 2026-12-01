"use client";
import { Form } from "./Form";
import type { ActionName } from "@/lib/client/run-action";
// Video text settings with a live 9:16 preview (PRD v4 AM4-11). The preview reads
// the same geometry module as both assembly paths, so it matches the output.
import { useMemo, useState } from "react";
import { COLORS, PRESETS, POSITIONS, SIZES, fitText, normalizeCaptionStyle, FRAME, type CaptionStyle } from "@/lib/core/caption-style";

const PRESET_LABEL: Record<string, string> = { "": "Default (reels safe for details, classic for subtitles)", classic: "Classic (the v3 look)", reels_safe: "Reels safe", bold: "Bold", minimal: "Minimal", brand: "Brand color" };
const COLOR_LABEL: Record<string, string> = { light_on_dark: "White on dark box", dark_on_light: "Dark on light box", brand: "Brand color" };

export function TextStyleForm(props: {
  action: ActionName;
  initial: CaptionStyle;
  brandColor: string | null;
  photoUrl: string | null;
  samples: { offer: string | null; cta: string; address: string; hours: string; line: string };
}) {
  const [st, setSt] = useState<CaptionStyle>(props.initial);
  const set = (patch: Partial<CaptionStyle>) => setSt((s) => normalizeCaptionStyle({ ...s, ...patch }));
  const scale = 270 / FRAME.width;
  const blocks = useMemo(() => {
    const out: { lines: string[]; box: ReturnType<typeof fitText>["box"] }[] = [];
    if (st.text_mode === "details_only") {
      if (st.details.offer && props.samples.offer) out.push(fitText(props.samples.offer, "overlay", st, props.brandColor));
    } else {
      out.push(fitText(props.samples.offer ?? "Fresh this week", "overlay", st, props.brandColor));
      out.push(fitText(props.samples.line, "subtitle", st, props.brandColor));
    }
    return out;
  }, [st, props.samples, props.brandColor]);
  const endLines = [st.details.cta && props.samples.cta, st.details.address && props.samples.address, st.details.hours && props.samples.hours].filter(Boolean) as string[];
  const endBox = endLines.length && st.text_mode === "details_only" ? fitText(endLines.join(" · "), "end_card", st, props.brandColor) : null;

  const box = (b: ReturnType<typeof fitText>["box"], lines: string[], key: string) => (
    <div
      key={key}
      style={{
        position: "absolute",
        top: `${b.yFrac * 100}%`,
        left: b.areaX * scale,
        width: b.areaW * scale,
        display: "flex",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          fontFamily: "DejaVu Sans, Arial, sans-serif",
          fontWeight: 700,
          fontSize: b.fontSize * scale,
          lineHeight: `${(b.fontSize + b.lineSpacing) * scale}px`,
          color: b.fontColor,
          background: `${b.boxColor}${Math.round(b.boxOpacity * 255).toString(16).padStart(2, "0")}`,
          padding: b.boxBorder * scale,
          textAlign: "center",
          whiteSpace: "pre",
        }}
      >
        {lines.join("\n")}
      </div>
    </div>
  );

  return (
    <Form action={props.action} className="card stack" id="video-text">
      <h3>Video text</h3>
      <p className="small muted">By default videos show no subtitles. On-screen text shows only important business details, taken from your profile and promotions word for word. Changing this never re-renders clips.</p>
      <div className="two">
        <div className="stack">
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend><strong>What the video shows</strong></legend>
            <label className="row" style={{ fontWeight: 400 }}><input type="radio" name="text_mode" value="details_only" checked={st.text_mode === "details_only"} onChange={() => set({ text_mode: "details_only" })} /> Business details only (recommended)</label>
            <label className="row" style={{ fontWeight: 400 }}><input type="radio" name="text_mode" value="captions" checked={st.text_mode === "captions"} onChange={() => set({ text_mode: "captions" })} /> Subtitles of the voiceover, plus the storyboard&apos;s text</label>
          </fieldset>
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend><strong>Details that may appear</strong></legend>
            {(["offer", "address", "hours", "cta"] as const).map((k) => (
              <label key={k} className="row" style={{ fontWeight: 400 }}>
                <input type="checkbox" name={`detail_${k}`} checked={st.details[k]} onChange={(e) => set({ details: { ...st.details, [k]: e.target.checked } })} />
                {{ offer: "Offer and price", address: "Address or area", hours: "Hours or days", cta: "Call to action" }[k]}
              </label>
            ))}
          </fieldset>
          <div className="two">
            <label>Style
              <select name="preset" value={st.preset ?? ""} onChange={(e) => set({ preset: (e.target.value || null) as CaptionStyle["preset"] })}>
                {["", ...PRESETS].map((p) => <option key={p} value={p}>{PRESET_LABEL[p]}</option>)}
              </select>
            </label>
            <label>Position
              <select name="position" value={st.position} onChange={(e) => set({ position: e.target.value as CaptionStyle["position"] })}>
                {POSITIONS.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
            <label>Size
              <select name="size" value={st.size} onChange={(e) => set({ size: e.target.value as CaptionStyle["size"] })}>
                {SIZES.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
            <label>Color
              <select name="color" value={st.color} onChange={(e) => set({ color: e.target.value as CaptionStyle["color"] })}>
                {COLORS.map((p) => <option key={p} value={p} disabled={p === "brand" && !props.brandColor}>{COLOR_LABEL[p]}</option>)}
              </select>
            </label>
          </div>
          <button type="submit" className="primary">Save video text</button>
        </div>
        <div>
          <div className="small muted" style={{ marginBottom: 6 }}>Preview (the Reels buttons and caption cover the bottom third and the right edge)</div>
          <div className="scene" style={{ width: 270 }}>
            <div className="frame" style={{ background: "#333" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {props.photoUrl && <img src={props.photoUrl} alt="" />}
              <div aria-hidden="true" style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: "35%", background: "repeating-linear-gradient(45deg, rgba(255,255,255,.08) 0 6px, transparent 6px 12px)", borderTop: "1px dashed rgba(255,255,255,.4)" }} />
              {blocks.map((b, i) => box(b.box, b.lines, `b${i}`))}
            </div>
          </div>
          {endBox && (
            <div className="scene" style={{ width: 270, marginTop: 8 }}>
              <div className="frame" style={{ background: "#222" }}>
                {box(endBox.box, endBox.lines, "end")}
                <div className="small" style={{ position: "absolute", top: 6, left: 8, color: "#bbb" }}>End card</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </Form>
  );
}
