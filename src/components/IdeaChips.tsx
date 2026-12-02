"use client";

/** Tap an idea to put it in the "What do you want to promote?" box. */
export function IdeaChips({ target, ideas }: { target: string; ideas: string[] }) {
  return (
    <div className="chip-btns">
      {ideas.map((idea) => (
        <button key={idea} type="button" onClick={() => {
          const el = document.getElementById(target) as HTMLTextAreaElement | null;
          if (!el) return;
          el.value = idea;
          el.focus();
        }}>{idea}</button>
      ))}
    </div>
  );
}
