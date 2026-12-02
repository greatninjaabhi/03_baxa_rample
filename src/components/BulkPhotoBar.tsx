"use client";
// Mass select in the photo library: the checkboxes on each photo card belong to
// this form through their `form` attribute, so the cards' own edit forms stay separate.
import { Spinner } from "./Progress";
import { useEffect, useState } from "react";
import { Form, useFormPending } from "./Form";
import type { ActionName } from "@/lib/client/run-action";

const selector = (formId: string) => `input[type=checkbox][name=ids][form="${formId}"]`;

function Buttons({ count }: { count: number }) {
  const pending = Boolean(useFormPending()?.pending);
  const off = pending || count === 0;
  return (
    <>
      <button type="submit" name="op" value="disable" disabled={off}>Turn off</button>
      <button type="submit" name="op" value="enable" disabled={off}>Turn on</button>
      <button
        type="submit"
        name="op"
        value="delete"
        className="danger"
        disabled={off}
        onClick={(e) => {
          if (!confirm(`Delete ${count} photo${count === 1 ? "" : "s"}? This cannot be undone.`)) e.preventDefault();
        }}
      >
        Delete
      </button>
      {pending && <span className="small muted inline-wait"><Spinner size={14} /> Working…</span>}
    </>
  );
}

export function BulkPhotoBar({ formId, action, total }: { formId: string; action: ActionName; total: number }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const update = () => setCount(document.querySelectorAll(`${selector(formId)}:checked`).length);
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(selector(formId)));
    boxes.forEach((b) => b.addEventListener("change", update));
    update();
    return () => boxes.forEach((b) => b.removeEventListener("change", update));
  }, [formId, total]);
  const setAll = (checked: boolean) => {
    document.querySelectorAll<HTMLInputElement>(selector(formId)).forEach((b) => (b.checked = checked));
    setCount(checked ? total : 0);
  };
  if (!total) return null;
  return (
    <Form id={formId} action={action} className="card row bulk-bar">
      <strong>{count ? `${count} selected` : "Select photos"}</strong>
      <button type="button" className="ghost" onClick={() => setAll(true)}>Select all</button>
      <button type="button" className="ghost" onClick={() => setAll(false)} disabled={!count}>Clear</button>
      <span className="bulk-sep" aria-hidden="true" />
      <Buttons count={count} />
      <span className="small muted">Turned-off photos stay here but are never used in new videos.</span>
    </Form>
  );
}
