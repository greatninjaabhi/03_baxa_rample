"use client";
import Link from "next/link";
import { useState } from "react";
import { useFormStatus } from "react-dom";
import { createVideoAction } from "@/app/actions";
import { Icon } from "./Icon";

function Buttons({ acknowledged, disabled }: { acknowledged: boolean; disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <div className="form-foot">
      <button type="submit" name="mode" value="manual" className="outline lg" disabled={disabled || pending}>
        <Icon name="pencil" size="sm" /> {pending ? "Working…" : "Edit manually instead"}
      </button>
      <button type="submit" name="mode" value="auto" className="primary lg" disabled={disabled || pending || !acknowledged}>
        <Icon name="bolt" size="sm" /> {pending ? "Creating…" : "Create & post automatically"}
      </button>
    </div>
  );
}

/** Figma "1 · Create": the heads-up must be acknowledged to create and post automatically. */
export function CreateForm({ photos, disabled, instagram }: { photos: string[]; disabled: boolean; instagram: { connected: boolean; label: string } }) {
  const [ack, setAck] = useState(false);
  return (
    <form action={createVideoAction} className="card">
      <div className="field">
        <label htmlFor="title">Project name</label>
        <input id="title" name="title" type="text" maxLength={80} placeholder="e.g. Root touch-up promo (optional)" disabled={disabled} />
      </div>
      <div className="field">
        <label htmlFor="prompt">What should the video show?</label>
        <textarea id="prompt" name="prompt" maxLength={500} required disabled={disabled}
          placeholder={'Describe the video in one line, e.g. "$25 Tuesday Fade special" or "Half-price pastries after 3pm"'} />
      </div>
      <div className="field">
        <label>Reference photos</label>
        <div className="photo-row">
          {photos.map((src, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={i} src={src} alt="" />
          ))}
          <Link href="/onboarding" className="add-tile"><Icon name="plus" /> Add</Link>
        </div>
        <div className="hint">Rample picks the best shots from your photo library.</div>
      </div>
      <div className="field">
        <label>Publish to</label>
        <div className="chips">
          <span className={instagram.connected ? "chip on" : "chip"}>
            <span className="pip ig" /> Instagram Reels {instagram.connected ? <span className="ok"><Icon name="check" size="sm" /></span> : <span className="muted small">· {instagram.label}</span>}
          </span>
        </div>
      </div>
      <div className="field heads-up">
        <div className="title"><Icon name="warning" /> Heads up before you create</div>
        <p>
          If you are working on more complex physics, such as multi-body interactions, fluid dynamics, or relativistic effects, the results may not turn out as expected.
          You can acknowledge this and let us post automatically, or review everything yourself in manual mode.
        </p>
        <label>
          <input type="checkbox" name="acknowledged" checked={ack} onChange={(e) => setAck(e.target.checked)} disabled={disabled} />
          I understand that complex physics may not produce a great outcome.
          <span className="badge good ack-chip">Acknowledged</span>
        </label>
      </div>
      <Buttons acknowledged={ack} disabled={disabled} />
      <p className={ack ? "form-note good" : "form-note"}>
        {ack ? "Thanks! We will generate your video and post it to Instagram Reels." : "Tick the box to continue automatically, or choose “Edit manually instead”."}
      </p>
    </form>
  );
}
