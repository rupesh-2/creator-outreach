/**
 * Business Fit Score (0–100) for Google Maps listings: is this an established business we can reach,
 * one that can plausibly pay $500–1,000 for software? Plays the role the Creator Quality Score plays
 * for creators. Deterministic, and every point comes from a listed fact.
 */
import type { ScoreBreakdown, ScoreComponent } from "@/lib/types";
import { priorityFor } from "./score";

export interface BusinessInput {
  review_count: number | null;
  rating: number | null;
  business_email: string | null;
  phone: string | null;
  external_url: string | null;
  permanently_closed: boolean;
}

function established(i: BusinessInput): ScoreComponent {
  const base = { key: "established", label: "Established business", max: 35 };
  const n = i.review_count;
  if (n == null) return { ...base, points: 0, reason: "Review count not collected.", confidence: "insufficient_data" };
  // Review volume is the best public proxy for customer volume, and so for budget.
  const points = n >= 300 ? 35 : n >= 100 ? 30 : n >= 50 ? 24 : n >= 20 ? 16 : n >= 5 ? 8 : 0;
  return { ...base, points, reason: `${n.toLocaleString("en")} Google reviews.`, confidence: "measured" };
}

function reputation(i: BusinessInput): ScoreComponent {
  const base = { key: "reputation", label: "Reputation", max: 20 };
  if (i.rating == null || !i.review_count) return { ...base, points: 0, reason: "No rating yet.", confidence: "insufficient_data" };
  const r = i.rating;
  const points = r >= 4.5 ? 20 : r >= 4.0 ? 15 : r >= 3.5 ? 8 : 0;
  return { ...base, points, reason: `${r.toFixed(1)}★ average rating.`, confidence: "measured" };
}

function reachable(i: BusinessInput): ScoreComponent {
  const base = { key: "reachable", label: "Can be contacted", max: 30 };
  const parts: string[] = [];
  let points = 0;
  if (i.business_email) {
    points += 20;
    parts.push("public email");
  }
  if (i.phone) {
    points += 10;
    parts.push("phone");
  }
  if (!points) return { ...base, points: 0, reason: "No email or phone found.", confidence: "measured" };
  return { ...base, points, reason: `Has ${parts.join(" and ")}.`, confidence: "measured" };
}

function presence(i: BusinessInput): ScoreComponent {
  const base = { key: "presence", label: "Online presence to work with", max: 15 };
  // A business with a site already pays for web things; one without is a build opportunity (scored separately).
  return i.external_url
    ? { ...base, points: 15, reason: "Lists its own website.", confidence: "measured" }
    : { ...base, points: 8, reason: "No website listed: a build opportunity, but no existing web spend.", confidence: "measured" };
}

export function scoreBusiness(i: BusinessInput): ScoreBreakdown {
  const components = [established(i), reputation(i), reachable(i), presence(i)];
  const warnings: string[] = [];
  let total = components.reduce((a, c) => a + c.points, 0);
  if (i.permanently_closed) {
    total = 0;
    warnings.push("Listing is marked permanently closed.");
  }
  if (!i.business_email) warnings.push("No public email: find one on their website or call.");
  return { total, priority: priorityFor(total), components, warnings };
}
