import type { SupabaseClient } from "@supabase/supabase-js";
import { CREATOR_STATUSES, PLATFORMS } from "@/lib/types";

export const SORTS = {
  score: "score",
  opportunity: "opportunity_score",
  prospect: "prospect_score",
  followers: "followers",
  views: "median_views",
  engagement: "engagement_rate",
  recent: "created_at",
  last_post: "last_posted_at",
} as const;

export interface CreatorFilters {
  q?: string;
  platform?: string;
  priority?: string;
  status?: string;
  /** high | promising | research | low | unscored */
  opportunity?: string;
  /** "target" | "unknown" | ISO country code */
  country?: string;
  sort?: string;
  dir?: string;
  page?: string;
}

/** Shared by the Discovery table and CSV export so both always agree. */
export function creatorQuery(db: SupabaseClient, f: CreatorFilters, columns = "*", targetCountries: string[] = []) {
  let q = db.from("creators").select(columns, { count: "exact" });
  if (f.q) {
    const term = f.q.replace(/[%,()"]/g, " ").trim();
    if (term) q = q.or(`handle.ilike.%${term}%,display_name.ilike.%${term}%,bio.ilike.%${term}%,niche.ilike.%${term}%`);
  }
  if (f.platform && (PLATFORMS as readonly string[]).includes(f.platform)) q = q.eq("platform", f.platform);
  if (f.priority === "unscored") q = q.is("priority", null);
  else if (f.priority && ["high", "medium", "low"].includes(f.priority)) q = q.eq("priority", f.priority);
  if (f.status && (CREATOR_STATUSES as readonly string[]).includes(f.status)) q = q.eq("status", f.status);
  if (f.opportunity === "unscored") q = q.is("opportunity_score", null);
  else if (f.opportunity && ["high", "promising", "research", "low"].includes(f.opportunity)) q = q.eq("opportunity_priority", f.opportunity);
  const codes = targetCountries.filter((c) => /^[A-Z]{2}$/.test(c));
  // Same rule as inTargetRegion(): a known target country (language is not evidence of location).
  if (f.country === "target" && codes.length) q = q.in("country", codes);
  else if (f.country === "unknown") q = q.is("country", null);
  else if (f.country && /^[A-Z]{2}$/.test(f.country)) q = q.eq("country", f.country);
  const col = SORTS[(f.sort ?? "score") as keyof typeof SORTS] ?? "score";
  return q.order(col, { ascending: f.dir === "asc", nullsFirst: false });
}
