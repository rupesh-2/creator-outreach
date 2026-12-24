import type { SupabaseClient } from "@supabase/supabase-js";
import { SITE_DOWN_EXCERPT } from "@/lib/scoring/opportunity";
import { ACTIVE_STATUSES, CREATOR_STATUSES, PLATFORMS, PRE_CONTACT_STATUSES } from "@/lib/types";

/** Reached out at least once: a send was recorded, or the lead has moved into conversation or closed after contact. */
const CONTACTED_FILTER = `last_contacted_at.not.is.null,status.in.(${[...ACTIVE_STATUSES, "won", "lost"].join(",")})`;

/** Website problems you can see for yourself and point to in a first email. */
const WEBSITE_PROBLEMS = [
  { signal: "no website" },
  { signal: "outdated website" },
  { signal: "site not secure (no HTTPS)" },
  { signal: "website down or unreachable", excerpt: SITE_DOWN_EXCERPT },
];
/** PostgREST or() list: the stored opportunity evidence contains any of the problems. */
export const websiteProblemFilter = WEBSITE_PROBLEMS.map((ev) => `opportunity_breakdown->factors.cs.${JSON.stringify(JSON.stringify([{ evidence: [ev] }]))}`).join(",");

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
  /** "email" = has an email, not contacted yet; "website" = the same, with a visible website problem */
  ready?: string;
  /** "todo" = never contacted (and allowed to be); "done" = contacted at least once */
  contact?: string;
  /** "target" | "unknown" | ISO country code */
  country?: string;
  sort?: string;
  dir?: string;
  page?: string;
}

/** Shared by the Discovery table and CSV export so both always agree. */
export function creatorQuery(db: SupabaseClient, f: CreatorFilters, columns = "*", targetCountries: string[] = [], head = false) {
  let q = db.from("creators").select(columns, { count: "exact", head });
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
  if (f.ready === "email" || f.ready === "website") q = q.not("business_email", "is", null).in("status", PRE_CONTACT_STATUSES);
  if (f.ready === "website") q = q.or(websiteProblemFilter);
  if (f.contact === "todo") q = q.is("last_contacted_at", null).in("status", PRE_CONTACT_STATUSES);
  else if (f.contact === "done") q = q.or(CONTACTED_FILTER);
  const codes = targetCountries.filter((c) => /^[A-Z]{2}$/.test(c));
  // Same rule as inTargetRegion(): a known target country (language is not evidence of location).
  if (f.country === "target" && codes.length) q = q.in("country", codes);
  else if (f.country === "unknown") q = q.is("country", null);
  else if (f.country && /^[A-Z]{2}$/.test(f.country)) q = q.eq("country", f.country);
  const col = SORTS[(f.sort ?? "score") as keyof typeof SORTS] ?? "score";
  return q.order(col, { ascending: f.dir === "asc", nullsFirst: false });
}
