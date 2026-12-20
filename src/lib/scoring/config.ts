/**
 * Scoring weights and pipeline thresholds. Defaults follow the product brief; the user can change them in Settings
 * (stored in settings.scoring_config). Weights don't have to add up to 100: each score is
 * (points earned ÷ weight of the factors that apply to this lead) × 100, so it always stays on a 0–100 scale.
 */
import { z } from "zod";

export const QUALITY_FACTORS = [
  { key: "credibility", label: "Business credibility", weight: 20 },
  { key: "relevance", label: "Audience relevance", weight: 15 },
  { key: "engagement", label: "Engagement quality", weight: 15 },
  { key: "consistency", label: "Content consistency", weight: 10 },
  { key: "monetization", label: "Existing monetization", weight: 15 },
  { key: "presence", label: "Professional presence", weight: 10 },
  { key: "size", label: "Audience size suitability", weight: 5 },
  { key: "contact", label: "Business contact availability", weight: 10 },
] as const;
export type QualityFactorKey = (typeof QUALITY_FACTORS)[number]["key"];

export const OPPORTUNITY_FACTORS = [
  { key: "software_interest", label: "Explicit software/developer interest", weight: 20 },
  { key: "operations", label: "Identifiable operational problem", weight: 20 },
  { key: "business", label: "Existing business or monetization", weight: 15 },
  { key: "digital_product", label: "Digital product potential", weight: 15 },
  { key: "workflows", label: "Repetitive workflows", weight: 10 },
  { key: "demand", label: "Audience or customer demand", weight: 10 },
  { key: "collaboration", label: "Evidence of collaboration intent", weight: 10 },
] as const;
export type OpportunityFactorKey = (typeof OPPORTUNITY_FACTORS)[number]["key"];

export interface ScoringConfig {
  quality: Record<QualityFactorKey, number>;
  opportunity: Record<OpportunityFactorKey, number>;
  /** Opportunity score pipeline bands: high ≥ high, promising ≥ promising, needs research ≥ research, else low. */
  thresholds: { high: number; promising: number; research: number };
}

const weights = <K extends string>(list: readonly { key: K; weight: number }[]) =>
  Object.fromEntries(list.map((f) => [f.key, f.weight])) as Record<K, number>;

export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  quality: weights(QUALITY_FACTORS),
  opportunity: weights(OPPORTUNITY_FACTORS),
  thresholds: { high: 80, promising: 65, research: 50 },
};

const weight = z.coerce.number().int().min(0).max(100);
const Raw = z
  .object({
    quality: z.record(z.string(), weight).optional(),
    opportunity: z.record(z.string(), weight).optional(),
    thresholds: z.object({ high: weight, promising: weight, research: weight }).partial().optional(),
  })
  .partial();

/**
 * Merge stored config over the defaults. Unknown keys and invalid values are ignored; thresholds must stay ordered
 * (high ≥ promising ≥ research) or the defaults are used, and at least one factor per score must keep a weight.
 */
export function resolveScoringConfig(raw: unknown): ScoringConfig {
  const parsed = Raw.safeParse(raw ?? {});
  const r = parsed.success ? parsed.data : {};
  const pick = <K extends string>(defaults: Record<K, number>, over?: Record<string, number>) => {
    const out = { ...defaults };
    for (const k of Object.keys(defaults) as K[]) if (over && typeof over[k] === "number") out[k] = over[k];
    return Object.values<number>(out).some((v) => v > 0) ? out : { ...defaults };
  };
  const t = { ...DEFAULT_SCORING_CONFIG.thresholds, ...(r.thresholds ?? {}) };
  const ordered = t.high >= t.promising && t.promising >= t.research;
  return {
    quality: pick(DEFAULT_SCORING_CONFIG.quality, r.quality),
    opportunity: pick(DEFAULT_SCORING_CONFIG.opportunity, r.opportunity),
    thresholds: ordered ? t : { ...DEFAULT_SCORING_CONFIG.thresholds },
  };
}

/** Points for a factor, given the share (0–1) of it earned and the configured weight. */
export const scaled = (share: number, weight: number) => Math.round(Math.max(0, Math.min(1, share)) * weight * 10) / 10;

/** Total on 0–100 from factors that apply. Factors marked not applicable are left out of the denominator. */
export function totalOf(factors: { points: number; max: number; applicable: boolean }[]): number {
  const applicable = factors.filter((f) => f.applicable);
  const possible = applicable.reduce((a, f) => a + f.max, 0);
  if (!possible) return 0;
  return Math.round((applicable.reduce((a, f) => a + f.points, 0) / possible) * 100);
}
