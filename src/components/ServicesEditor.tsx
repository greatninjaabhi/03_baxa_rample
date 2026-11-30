"use client";
import { useRef, useState } from "react";

type Service = { name: string; price: string };
type Row = Service & { key: number };

/** One Service box and one Price box per row. Submits as repeated `service_name` / `service_price` fields. */
export function ServicesEditor({ initial }: { initial: Service[] }) {
  const nextKey = useRef(0);
  const makeRow = (s: Service = { name: "", price: "" }): Row => ({ ...s, key: nextKey.current++ });
  const [rows, setRows] = useState<Row[]>(() => (initial.length ? initial : [{ name: "", price: "" }]).map((s) => makeRow(s)));

  const update = (key: number, patch: Partial<Service>) => setRows((r) => r.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const remove = (key: number) => setRows((r) => (r.length > 1 ? r.filter((x) => x.key !== key) : [makeRow()]));

  return (
    <div className="stack">
      {rows.map((r, i) => (
        <div key={r.key} className="row" style={{ flexWrap: "nowrap" }}>
          <input
            name="service_name"
            type="text"
            aria-label={`Service ${i + 1} name`}
            placeholder={i === 0 ? "Fade" : "Service"}
            maxLength={80}
            value={r.name}
            onChange={(e) => update(r.key, { name: e.target.value })}
            style={{ flex: "2 1 0", minWidth: 0 }}
          />
          <input
            name="service_price"
            type="text"
            inputMode="decimal"
            aria-label={`Service ${i + 1} price`}
            placeholder={i === 0 ? "30" : "Price"}
            maxLength={20}
            value={r.price}
            onChange={(e) => update(r.key, { price: e.target.value })}
            style={{ flex: "1 1 0", minWidth: 0 }}
          />
          <button type="button" className="ghost" aria-label={`Remove service ${i + 1}`} onClick={() => remove(r.key)}>Remove</button>
        </div>
      ))}
      <div><button type="button" onClick={() => setRows((r) => [...r, makeRow()])}>+ Add service</button></div>
    </div>
  );
}
