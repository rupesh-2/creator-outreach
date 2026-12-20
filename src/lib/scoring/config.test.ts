import { describe, expect, it } from "vitest";
import { DEFAULT_SCORING_CONFIG, resolveScoringConfig, scaled, totalOf } from "./config";

describe("scoring config", () => {
  it("defaults match the brief and each score's weights sum to 100", () => {
    const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
    expect(sum(DEFAULT_SCORING_CONFIG.quality)).toBe(100);
    expect(sum(DEFAULT_SCORING_CONFIG.opportunity)).toBe(100);
    expect(DEFAULT_SCORING_CONFIG.thresholds).toEqual({ high: 80, promising: 65, research: 50 });
  });

  it("merges stored values over defaults and ignores junk", () => {
    const c = resolveScoringConfig({ quality: { credibility: 30, bogus: 99 }, opportunity: { demand: "12" }, thresholds: { high: 90 } });
    expect(c.quality.credibility).toBe(30);
    expect((c.quality as Record<string, number>).bogus).toBeUndefined();
    expect(c.opportunity.demand).toBe(12);
    expect(c.thresholds).toEqual({ high: 90, promising: 65, research: 50 });
    expect(resolveScoringConfig(null)).toEqual(DEFAULT_SCORING_CONFIG);
    expect(resolveScoringConfig("nope")).toEqual(DEFAULT_SCORING_CONFIG);
  });

  it("rejects out-of-order thresholds and all-zero weights", () => {
    expect(resolveScoringConfig({ thresholds: { high: 40, promising: 65, research: 50 } }).thresholds).toEqual(DEFAULT_SCORING_CONFIG.thresholds);
    const zero = Object.fromEntries(Object.keys(DEFAULT_SCORING_CONFIG.quality).map((k) => [k, 0]));
    expect(resolveScoringConfig({ quality: zero }).quality).toEqual(DEFAULT_SCORING_CONFIG.quality);
  });

  it("scales shares and normalises totals over applicable factors", () => {
    expect(scaled(1.5, 20)).toBe(20);
    expect(scaled(0.25, 15)).toBe(3.8);
    expect(totalOf([{ points: 10, max: 20, applicable: true }, { points: 0, max: 30, applicable: false }])).toBe(50);
    expect(totalOf([])).toBe(0);
  });
});
