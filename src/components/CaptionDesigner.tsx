"use client";
// The caption designer: quick looks, then font, color, size, background, where
// it sits and how it moves, with a live animated preview. The preview draws the
// same pieces as the video renderer (caption-anim.ts), so it matches the video.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ANIMATION_LABEL, ANIMATIONS, BACKGROUND_LABEL, BACKGROUNDS, CAPTION_POSITIONS, FONT_LABEL, FONTS, FRAME, POSITION_LABEL, SIZES,
  fitText, fontFile, karaokeColor, normalizeCaptionStyle, readability, subtitlePages, textBox, type CaptionStyle, type FontId,
} from "@/lib/core/caption-style";
import { compileBlock, pieceAt, type TextPiece } from "@/lib/core/caption-anim";
import { clearOfSubtitles } from "@/lib/core/text-plan";

const TEXT_SWATCHES: [string, string][] = [["#ffffff", "White"], ["#ffd400", "Yellow"], ["#111111", "Black"], ["#f26b2c", "Orange"], ["#ff3b30", "Red"], ["#ff4fa3", "Pink"], ["#4da3ff", "Blue"], ["#34c759", "Green"]];
const BG_SWATCHES: [string, string][] = [["#000000", "Black"], ["#ffffff", "White"], ["#f26b2c", "Orange"], ["#ffd400", "Yellow"], ["#2b59c3", "Blue"], ["#ff4fa3", "Pink"]];
const SIZE_LABEL: Record<string, string> = { small: "S", medium: "M", large: "L", xl: "XL" };
const LOOP_S = 6;

type Look = { name: string; sub: string; style: Partial<CaptionStyle> };

function looks(brand: string | null): Look[] {
  const all: Look[] = [
    { name: "Original", sub: "The first Rample look", style: { preset: null, font: "classic", text_color: null, background: "box", bg_color: null, bg_opacity: null, animation: "none", uppercase: false, caption_position: null, highlight_color: null, size: "medium" } },
    { name: "Clean", sub: "Modern, soft fade", style: { preset: "reels_safe", font: "modern", text_color: "#ffffff", background: "box", bg_color: "#000000", bg_opacity: 0.6, animation: "fade", uppercase: false, caption_position: "lower", size: "medium" } },
    { name: "Bold pop", sub: "Yellow, outlined, pops", style: { preset: "reels_safe", font: "headline", text_color: "#ffd400", background: "outline", bg_color: "#000000", bg_opacity: null, animation: "pop", uppercase: true, caption_position: "middle", size: "large" } },
    { name: "Karaoke", sub: "Words light up", style: { preset: "reels_safe", font: "modern", text_color: "#ffffff", background: "shadow", bg_color: null, bg_opacity: null, animation: "karaoke", highlight_color: "#ffd400", uppercase: false, caption_position: "lower", size: "medium" } },
    { name: "Big words", sub: "A few words at a time", style: { preset: "reels_safe", font: "headline", text_color: "#ffffff", background: "outline", bg_color: "#000000", bg_opacity: null, animation: "one_word", uppercase: true, caption_position: "middle", size: "large" } },
    { name: "Highlight", sub: "Color bars, word by word", style: { preset: "reels_safe", font: "rounded", text_color: "#ffffff", background: "highlight", bg_color: "#f26b2c", bg_opacity: 1, animation: "word_by_word", uppercase: false, caption_position: "lower", size: "medium" } },
    { name: "Elegant", sub: "Serif, slides up", style: { preset: "reels_safe", font: "elegant", text_color: "#ffffff", background: "shadow", bg_color: null, bg_opacity: null, animation: "slide", uppercase: false, caption_position: "lower", size: "large" } },
    { name: "Handwritten", sub: "Marker, outlined", style: { preset: "reels_safe", font: "marker", text_color: "#ffffff", background: "outline", bg_color: "#000000", bg_opacity: null, animation: "pop", uppercase: false, caption_position: "lower", size: "medium" } },
  ];
  if (brand) all.push({ name: "Brand", sub: "Your brand color", style: { preset: "reels_safe", font: "modern", text_color: null, background: "box", bg_color: brand, bg_opacity: 1, animation: "slide", uppercase: false, caption_position: "lower", size: "medium" } });
  return all;
}

/** One @font-face per caption font, served by /api/fonts. */
function FontFaces() {
  const css = FONTS.map((f) => `@font-face{font-family:"rample-${f}";src:url("/api/fonts/${fontFile(f)}") format("truetype");font-display:swap;}`).join("");
  return <style>{css}</style>;
}

const rgba = (hex: string, a: number) => {
  const h = hex.replace("#", "");
  return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${a})`;
};

/** Draws caption pieces at time t, scaled into a phone frame of `width` px. */
function PreviewLayer({ pieces, t, width }: { pieces: TextPiece[]; t: number; width: number }) {
  const k = width / FRAME.width;
  return (
    <>
      {pieces.map((p, i) => {
        const s = pieceAt(p, t);
        if (!s.visible) return null;
        const pad = p.box?.border ?? 0;
        const lineH = (p.fontSize + p.lineSpacing) * k;
        // Pop scales around the line's own centre, like the video.
        const centre = p.fx.popCenterY;
        const ownC = p.y + (p.lines.length * (p.fontSize + p.lineSpacing) - p.lineSpacing) / 2;
        const shiftY = centre != null ? (centre + (ownC - centre) * s.scale - ownC) * k : 0;
        const style: React.CSSProperties = {
          position: "absolute",
          top: (p.y - pad) * k + s.dy * k + shiftY,
          left: p.left != null ? (p.left - pad) * k : p.areaX * k,
          width: p.left != null ? undefined : p.areaW * k,
          display: "flex",
          justifyContent: p.left != null ? "flex-start" : "center",
          opacity: s.alpha,
          pointerEvents: "none",
          transform: s.scale !== 1 ? `scale(${s.scale})` : undefined,
          transformOrigin: "center center",
        };
        const inner: React.CSSProperties = {
          fontFamily: `"rample-${p.font}", sans-serif`,
          fontSize: p.fontSize * k,
          lineHeight: `${p.lines.length > 1 ? lineH : p.fontSize * k * 1.18}px`,
          color: rgba(p.color, p.textOpacity),
          whiteSpace: "pre",
          padding: pad * k,
          background: p.box ? rgba(p.box.color, p.box.opacity) : undefined,
          WebkitTextStroke: p.outline ? `${Math.max(1, p.outline.width * k)}px ${p.outline.color}` : undefined,
          paintOrder: p.outline ? "stroke fill" : undefined,
          textShadow: p.shadow ? `${p.shadow.offset * k}px ${p.shadow.offset * k}px 0 ${rgba(p.shadow.color, p.shadow.opacity)}` : undefined,
        };
        return <div key={i} style={style}><div style={inner}>{p.lines.join("\n")}</div></div>;
      })}
    </>
  );
}

export function CaptionDesigner(props: {
  initial: CaptionStyle;
  brandColor: string | null;
  photoUrl: string | null;
  samples: { headline: string; line: string; detail: string | null };
  /** Show "what text appears" (subtitles or business details) and the detail checkboxes. */
  showWhat?: boolean;
  /** Called on every change, for a parent that previews something else. */
  onChange?: (s: CaptionStyle) => void;
}) {
  const [st, setSt] = useState<CaptionStyle>(props.initial);
  const set = (patch: Partial<CaptionStyle>) => setSt((s) => normalizeCaptionStyle({ ...s, ...patch }));
  useEffect(() => props.onChange?.(st), [st]); // eslint-disable-line react-hooks/exhaustive-deps
  const brand = props.brandColor;
  const width = 270;

  // The preview timeline: a headline (or business detail) for the whole loop, and two subtitle lines.
  const pieces = useMemo(() => {
    const out: TextPiece[] = [];
    if (st.text_mode === "captions") {
      const h = fitText(props.samples.headline, "overlay", st, brand);
      out.push(...compileBlock({ lines: h.lines, box: clearOfSubtitles(h.box, h.lines.length, st, brand), startS: 0.2, endS: LOOP_S - 0.2, role: "overlay" }, st.animation));
      const half = (LOOP_S - 0.6) / 2;
      const lines = [props.samples.line, "Walk in any day this week"];
      lines.forEach((l, i) => {
        for (const p of subtitlePages(l, half, st, brand)) out.push(...compileBlock({ lines: p.lines, box: p.box, startS: 0.4 + i * half + p.startS, endS: 0.4 + i * half + p.endS, role: "subtitle" }, st.animation));
      });
    } else {
      const d = fitText(props.samples.detail ?? props.samples.headline, "overlay", st, brand);
      out.push(...compileBlock({ lines: d.lines, box: d.box, startS: 0.2, endS: LOOP_S - 0.2, role: "overlay" }, st.animation));
    }
    return out;
  }, [st, brand, props.samples]);

  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(true);
  const t0 = useRef<number | null>(null);
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = (now: number) => {
      if (t0.current == null) t0.current = now;
      setT(((now - t0.current) / 1000) % LOOP_S);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
  const replay = () => { t0.current = null; setPlaying(true); };

  const sample = textBox(st.text_mode === "captions" ? "subtitle" : "overlay", st, brand);
  const read = readability(sample);
  const isCaptions = st.text_mode === "captions";
  const swatch = (color: string, on: boolean, label: string, onClick: () => void) => (
    <button type="button" key={color + label} className={on ? "swatch on" : "swatch"} style={{ background: color }} title={label} aria-label={label} aria-pressed={on} onClick={onClick} />
  );

  return (
    <div className="designer">
      <FontFaces />
      {/* Everything the forms save. */}
      <input type="hidden" name="style_fields" value="1" />
      {props.showWhat && <input type="hidden" name="has_details" value="1" />}
      <input type="hidden" name="text_mode" value={st.text_mode} />
      <input type="hidden" name="preset" value={st.preset ?? ""} />
      <input type="hidden" name="position" value={st.position} />
      <input type="hidden" name="size" value={st.size} />
      <input type="hidden" name="color" value={st.color} />
      <input type="hidden" name="font" value={st.font} />
      <input type="hidden" name="caption_position" value={st.caption_position ?? ""} />
      <input type="hidden" name="text_color" value={st.text_color ?? ""} />
      <input type="hidden" name="background" value={st.background} />
      <input type="hidden" name="bg_color" value={st.bg_color ?? ""} />
      <input type="hidden" name="bg_opacity" value={st.bg_opacity ?? ""} />
      <input type="hidden" name="animation" value={st.animation} />
      <input type="hidden" name="highlight_color" value={st.highlight_color ?? ""} />
      {st.uppercase && <input type="hidden" name="uppercase" value="on" />}
      {props.showWhat && (["offer", "address", "hours", "cta"] as const).map((k) => st.details[k] && <input key={k} type="hidden" name={`detail_${k}`} value="on" />)}

      <div className="designer-controls">
        {props.showWhat && (
          <section className="dz">
            <div className="dz-title">What words appear</div>
            <div className="opts">
              <button type="button" className={!isCaptions ? "opt-btn on" : "opt-btn"} onClick={() => set({ text_mode: "details_only" })}>
                <strong>Business details only</strong><span>Your offer, hours and address</span>
              </button>
              <button type="button" className={isCaptions ? "opt-btn on" : "opt-btn"} onClick={() => set({ text_mode: "captions" })}>
                <strong>Captions of the voiceover</strong><span>Plus each scene’s headline</span>
              </button>
            </div>
            {!isCaptions && (
              <div className="pills" style={{ marginTop: 10 }}>
                {(["offer", "address", "hours", "cta"] as const).map((k) => (
                  <label key={k}><input type="checkbox" checked={st.details[k]} onChange={(e) => set({ details: { ...st.details, [k]: e.target.checked } })} /> {{ offer: "Offer & price", address: "Address", hours: "Hours", cta: "Call to action" }[k]}</label>
                ))}
              </div>
            )}
          </section>
        )}

        <section className="dz">
          <div className="dz-title">Quick looks <span className="muted">tap one, then fine-tune below</span></div>
          <div className="look-grid">
            {looks(brand).map((l) => {
              const ls = normalizeCaptionStyle({ ...st, ...l.style });
              const b = textBox("overlay", ls, brand);
              const deco: React.CSSProperties = {
                fontFamily: `"rample-${ls.font}", sans-serif`,
                color: b.fontColor,
                textTransform: ls.uppercase ? "uppercase" : undefined,
                background: ls.background === "box" || ls.background === "highlight" ? rgba(b.boxColor, b.boxOpacity) : undefined,
                WebkitTextStroke: ls.background === "outline" ? `1.5px ${b.boxColor}` : undefined,
                paintOrder: "stroke fill",
                textShadow: ls.background === "shadow" ? "2px 2px 0 rgba(0,0,0,.75)" : undefined,
              };
              return (
                <button type="button" key={l.name} className="look" onClick={() => set(l.style)}>
                  <span className="look-sample"><span style={deco}>Fresh cuts</span></span>
                  <strong>{l.name}</strong>
                  <span className="muted">{l.sub}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="dz">
          <div className="dz-title">Font</div>
          <div className="font-grid">
            {FONTS.map((f) => (
              <button type="button" key={f} className={st.font === f ? "font-btn on" : "font-btn"} aria-pressed={st.font === f} onClick={() => set({ font: f as FontId })}>
                <span style={{ fontFamily: `"rample-${f}", sans-serif` }}>Aa</span>
                {FONT_LABEL[f]}
              </button>
            ))}
          </div>
          <label className="row" style={{ marginTop: 10, fontWeight: 400 }}><input type="checkbox" checked={st.uppercase} onChange={(e) => set({ uppercase: e.target.checked })} /> ALL CAPITALS</label>
        </section>

        <section className="dz">
          <div className="dz-title">Text color</div>
          <div className="swatches">
            <button type="button" className={!st.text_color ? "swatch auto on" : "swatch auto"} onClick={() => set({ text_color: null })} aria-pressed={!st.text_color}>Auto</button>
            {TEXT_SWATCHES.map(([c, n]) => swatch(c, st.text_color === c, n, () => set({ text_color: c })))}
            {brand && swatch(brand, st.text_color === brand, "Brand color", () => set({ text_color: brand }))}
            <label className="swatch custom" title="Pick any color"><input type="color" value={st.text_color ?? "#ffffff"} onChange={(e) => set({ text_color: e.target.value })} aria-label="Pick any text color" />+</label>
          </div>
        </section>

        <section className="dz">
          <div className="dz-title">Size</div>
          <div className="pills">
            {SIZES.map((z) => <label key={z}><input type="radio" name="size_pick" checked={st.size === z} onChange={() => set({ size: z })} /> {SIZE_LABEL[z]}</label>)}
          </div>
        </section>

        <section className="dz">
          <div className="dz-title">Background</div>
          <div className="pills">
            {BACKGROUNDS.map((bg) => <label key={bg}><input type="radio" name="bg_pick" checked={st.background === bg} onChange={() => set({ background: bg })} /> {BACKGROUND_LABEL[bg]}</label>)}
          </div>
          {st.background !== "none" && st.background !== "shadow" && (
            <>
              <div className="swatches" style={{ marginTop: 12 }}>
                <span className="small muted" style={{ marginRight: 4 }}>{st.background === "outline" ? "Outline color" : "Background color"}</span>
                <button type="button" className={!st.bg_color ? "swatch auto on" : "swatch auto"} onClick={() => set({ bg_color: null })}>Auto</button>
                {BG_SWATCHES.map(([c, n]) => swatch(c, st.bg_color === c, n, () => set({ bg_color: c })))}
                {brand && swatch(brand, st.bg_color === brand, "Brand color", () => set({ bg_color: brand }))}
                <label className="swatch custom" title="Pick any color"><input type="color" value={st.bg_color ?? "#000000"} onChange={(e) => set({ bg_color: e.target.value })} aria-label="Pick any background color" />+</label>
              </div>
              {st.background !== "outline" && (
                <label className="row small" style={{ marginTop: 10, fontWeight: 400 }}>
                  See-through
                  <input type="range" min={20} max={100} step={5} value={Math.round((st.bg_opacity ?? sample.boxOpacity) * 100)} onChange={(e) => set({ bg_opacity: Number(e.target.value) / 100 })} aria-label="Background strength" style={{ flex: 1, maxWidth: 220 }} />
                  Solid
                </label>
              )}
            </>
          )}
        </section>

        <section className="dz">
          <div className="dz-title">{isCaptions ? "Where captions go" : "Where the words go"}</div>
          {isCaptions ? (
            <div className="place-row">
              <div className="place-phone" role="radiogroup" aria-label="Where captions go">
                {CAPTION_POSITIONS.map((p) => (
                  <button type="button" key={p} role="radio" aria-checked={st.caption_position === p} className={st.caption_position === p ? "zone on" : "zone"} onClick={() => set({ caption_position: p })}>{POSITION_LABEL[p]}</button>
                ))}
              </div>
              <div className="small muted" style={{ flex: 1 }}>
                Tap a spot on the phone. {st.caption_position === "bottom" ? "Heads up: Instagram’s caption and buttons cover the bottom of the screen." : "The headline moves out of the way automatically."}
                {st.caption_position && <div style={{ marginTop: 8 }}><button type="button" className="ghost sm" onClick={() => set({ caption_position: null })}>Use the original spot</button></div>}
                <div style={{ marginTop: 12 }}>Headline</div>
                <div className="pills" style={{ marginTop: 6 }}>
                  {(["upper", "middle", "lower"] as const).map((p) => <label key={p}><input type="radio" name="pos_pick" checked={st.position === p} onChange={() => set({ position: p })} /> {POSITION_LABEL[p]}</label>)}
                </div>
              </div>
            </div>
          ) : (
            <div className="pills">
              {(["upper", "middle", "lower"] as const).map((p) => <label key={p}><input type="radio" name="pos_pick" checked={st.position === p} onChange={() => set({ position: p })} /> {POSITION_LABEL[p]}</label>)}
            </div>
          )}
        </section>

        <section className="dz">
          <div className="dz-title">Animation</div>
          <div className="anim-grid">
            {ANIMATIONS.map((a) => (
              <button type="button" key={a} className={st.animation === a ? "anim-btn on" : "anim-btn"} aria-pressed={st.animation === a} onClick={() => { set({ animation: a }); replay(); }}>
                <strong>{ANIMATION_LABEL[a].name}</strong>
                <span>{ANIMATION_LABEL[a].hint}</span>
              </button>
            ))}
          </div>
          {st.animation === "karaoke" && (
            <div className="swatches" style={{ marginTop: 12 }}>
              <span className="small muted" style={{ marginRight: 4 }}>Light-up color</span>
              {[["#ffd400", "Yellow"], ["#34c759", "Green"], ["#4da3ff", "Blue"], ["#ff4fa3", "Pink"], ["#f26b2c", "Orange"]].map(([c, n]) => swatch(c, karaokeColor(sample) === c, n, () => set({ highlight_color: c })))}
              <label className="swatch custom" title="Pick any color"><input type="color" value={karaokeColor(sample)} onChange={(e) => set({ highlight_color: e.target.value })} aria-label="Pick any light-up color" />+</label>
            </div>
          )}
          {!isCaptions && ["word_by_word", "karaoke", "one_word"].includes(st.animation) && <p className="small muted" style={{ margin: "10px 0 0" }}>Business details are short, so they pop in instead. Turn on captions to see this one in full.</p>}
        </section>
      </div>

      <aside className="designer-preview">
        <div className="phone-frame" style={{ width }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {props.photoUrl ? <img src={props.photoUrl} alt="" /> : <div className="phone-bg" />}
          <div className="reels-cover" aria-hidden="true"><span>Instagram covers this</span></div>
          <PreviewLayer pieces={pieces} t={t} width={width} />
        </div>
        <div className="row" style={{ justifyContent: "center", marginTop: 10 }}>
          <button type="button" className="sm" onClick={replay}>↻ Replay</button>
          <button type="button" className="ghost sm" onClick={() => setPlaying((p) => !p)}>{playing ? "Pause" : "Play"}</button>
        </div>
        {!read.ok && read.note && <p className="small warn-note">{read.note}</p>}
      </aside>
    </div>
  );
}
