"use client";

/** Quick-change chips on the Edit shot page: each fills the "describe what to change" box. */
export function ChipFill({ target, chips }: { target: string; chips: string[] }) {
  return (
    <div className="chip-btns">
      {chips.map((c) => (
        <button key={c} type="button" onClick={() => {
          const el = document.getElementById(target) as HTMLInputElement | null;
          if (!el) return;
          el.value = el.value.trim() ? `${el.value.trim()}, ${c.toLowerCase()}` : c;
          el.focus();
        }}>+ {c}</button>
      ))}
    </div>
  );
}
