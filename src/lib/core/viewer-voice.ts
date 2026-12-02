// Words people see and hear in a video (voiceover, on-screen text, the post
// caption) talk to the viewer: why they should care and what to do next. They
// never narrate the picture ("a barber trims hair", "close-up of a latte").
// The picture is already on screen; describing it wastes the viewer's time.

const FRAME_TALK: RegExp[] = [
  /\bclose[- ]?ups?\b/i,
  /\b(wide|medium|detail|establishing|tracking|aerial) shots?\b/i,
  /\bshots? of\b/i,
  /\bover[- ]the[- ]shoulder\b/i,
  /\bthe camera\b/i,
  /\bcamera (pans|pushes|moves|zooms|glides|tilts|tracks)\b/i,
  /\b(slow|gentle) (push|pan|zoom|dolly)\b/i,
  /\bin (this|the) (video|clip|shot|scene|frame|reel)\b/i,
  /\b(this|the) (video|clip|reel|scene) (shows|features|captures|highlights)\b/i,
  /\bwe see\b/i,
  /\b(is|are) (shown|seen|pictured|visible)\b/i,
  /\bfootage of\b/i,
  /\bthe frame\b/i,
  /\bin the (background|foreground)\b/i,
  // "A barber is trimming...", "Hands are working...", "The stylist carefully cuts..."
  /^(a|an|the|two|three)\s+[a-z]+(\s+[a-z]+)?\s+(is|are)\s+[a-z]+ing\b/i,
  /^(hands?|fingers|steam|light|sunlight)\s+[a-z]+s?\b.*\b(at|on|over|across) the\b/i,
];

/** True when the text narrates what is on screen instead of speaking to the viewer. */
export function describesFrame(text: string | null | undefined): boolean {
  const t = (text ?? "").trim();
  if (!t) return false;
  return FRAME_TALK.some((re) => re.test(t));
}

/** One feedback line per scene field that narrates the picture, for a regeneration request. */
export function frameTalkProblems(scenes: { voiceover: string; on_screen_text: string }[]): string[] {
  const out: string[] = [];
  scenes.forEach((s, i) => {
    if (describesFrame(s.voiceover)) out.push(`Scene ${i + 1} voiceover describes the picture ("${s.voiceover.slice(0, 80)}"). Speak to the viewer instead: why they should care or what to do.`);
    if (describesFrame(s.on_screen_text)) out.push(`Scene ${i + 1} on_screen_text describes the picture ("${s.on_screen_text.slice(0, 80)}"). Write a line aimed at the viewer instead.`);
  });
  return out;
}

export const VIEWER_RULE = `Write every word the viewer reads or hears (voiceover, on_screen_text, the post caption) TO the viewer, a potential local customer: what they get, why it matters to them, and what to do next. Use "you" and "your" where it fits. Never narrate or describe what is on screen (no "a barber trims hair", "close-up of a latte", "hands work at the station", "this video shows", "the camera pans"): the viewer can already see it. Good: "Your fade, sharp for weeks." "Craving something warm?" "Walk in, no appointment needed." Bad: "A stylist cuts hair in the salon." "Steam rises from a fresh coffee."`;
