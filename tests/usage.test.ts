import { describe, expect, it } from "vitest";
import { claudeCostUsd, fmtUsd, usageParts } from "@/lib/server/usage";

describe("Claude cost", () => {
  it("prices input, output and cache tokens per model", () => {
    // Opus 5.5: $4 in, $20 out, $0.20 cache read per million tokens.
    expect(claudeCostUsd({ model: "claude-opus-5-5", input_tokens: 1_000_000, output_tokens: 0 })).toBeCloseTo(4);
    expect(claudeCostUsd({ model: "claude-opus-5-5", input_tokens: 0, output_tokens: 1_000_000 })).toBeCloseTo(20);
    expect(claudeCostUsd({ model: "claude-opus-5-5", input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 })).toBeCloseTo(0.2);
    expect(claudeCostUsd({ model: "claude-opus-5-5", input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1_000_000 })).toBeCloseTo(5);
    expect(claudeCostUsd({ model: "claude-sonnet-5-5", input_tokens: 2000, output_tokens: 1000 })).toBeCloseTo(0.014);
  });
  it("splits usage by the model that served each part when a fallback ran", () => {
    const parts = usageParts({
      model: "claude-opus-4-8",
      usage: {
        input_tokens: 300,
        output_tokens: 40,
        iterations: [
          { type: "message", model: "claude-opus-5-5", input_tokens: 100, output_tokens: 10 },
          { type: "fallback_message", model: "claude-opus-4-8", input_tokens: 200, output_tokens: 30 },
        ],
      },
    });
    expect(parts.map((p) => p.model)).toEqual(["claude-opus-5-5", "claude-opus-4-8"]);
    expect(usageParts({ model: "claude-opus-5-5", usage: { input_tokens: 5, output_tokens: 6, iterations: null } })).toEqual([
      { model: "claude-opus-5-5", input_tokens: 5, output_tokens: 6, iterations: null },
    ]);
  });
  it("formats dollars", () => {
    expect(fmtUsd(0)).toBe("$0.00");
    expect(fmtUsd(0.004)).toBe("<$0.01");
    expect(fmtUsd(1.2345)).toBe("$1.23");
  });
});
