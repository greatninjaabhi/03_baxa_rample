// Captions, voiceover and on-screen text talk to the viewer; they never narrate the picture.
import { describe, expect, it } from "vitest";
import { describesFrame, frameTalkProblems } from "@/lib/core/viewer-voice";
import { CAPTION_SYSTEM, EDIT_SYSTEM, STORYBOARD_SYSTEM } from "@/lib/server/ai/prompts";

describe("viewer voice", () => {
  it("catches lines that describe the frame", () => {
    for (const t of [
      "A barber is trimming a client's beard.",
      "Close-up of a fresh latte with steam rising",
      "Hands work calmly at the workstation",
      "This video shows our cozy salon",
      "The camera pans across the bakery",
      "Fresh bread is shown on the counter",
      "Slow push in on the storefront",
      "We see the stylist finishing a cut",
    ]) expect(describesFrame(t), t).toBe(true);
  });

  it("lets lines aimed at the viewer through", () => {
    for (const t of [
      "Your fade, sharp for weeks.",
      "Craving something warm?",
      "Walk in, no appointment needed.",
      "20% off all cuts this week",
      "Book with the link in our bio",
      "Treat yourself to the best croissant in town",
      "",
    ]) expect(describesFrame(t), t).toBe(false);
  });

  it("names the scene and field to rewrite", () => {
    const p = frameTalkProblems([{ voiceover: "Your best cut yet.", on_screen_text: "" }, { voiceover: "A stylist is cutting hair", on_screen_text: "Close-up of scissors" }]);
    expect(p).toHaveLength(2);
    expect(p[0]).toMatch(/^Scene 2 voiceover/);
    expect(p[1]).toMatch(/^Scene 2 on_screen_text/);
  });

  it("every prompt that writes viewer-facing words carries the rule", () => {
    for (const s of [STORYBOARD_SYSTEM, CAPTION_SYSTEM, EDIT_SYSTEM]) expect(s).toMatch(/Never narrate or describe what is on screen/);
  });
});
