/**
 * Quality Score (0–100): is this a credible, reachable lead worth working with? Independent of the Software
 * Opportunity Score. Deterministic, weights from Settings (see ./config). The same eight factors apply to creators
 * and to Google Maps listings; factors that can't apply to a listing (posting consistency, engagement, audience size)
 * are marked not applicable and left out of the total rather than scored 0.
 */
import type { Priority, ScoreBreakdown, ScoreComponent } from "@/lib/types";
import { DEFAULT_SCORING_CONFIG, QUALITY_FACTORS, scaled, totalOf, type QualityFactorKey, type ScoringConfig } from "./config";
import type { AggregateMetrics } from "./metrics";

export const QUALITY_SCORE_VERSION = 2;

export interface ScoreInput {
  followers: number | null;
  following: number | null;
  bio: string | null;
  niche: string | null;
  display_name?: string | null;
  business_email: string | null;
  phone?: string | null;
  external_url: string | null;
  captions: string[];
  metrics: AggregateMetrics;
  /** Share (0–1) of the opportunity score's "existing business" factor, and its signals: the monetization evidence. */
  monetization?: { share: number; signals: string[] };
  /** Evidence you recorded for quality factors. */
  manual?: { factor: string | null; category: "confirmed" | "observed" | "hypothesis"; excerpt: string; url?: string | null }[];
}

export interface ScoreConfig {
  target_niches: string[];
  min_followers: number;
  max_followers: number;
  scoring?: ScoringConfig;
  now?: Date;
}

type Part = Omit<ScoreComponent, "key" | "label" | "max" | "points"> & { share: number };

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const fmt = (n: number) => Intl.NumberFormat("en", { notation: "compact" }).format(n);

/** Quality priority bands (separate from the opportunity thresholds). */
export function priorityFor(total: number): Priority {
  if (total >= 70) return "high";
  if (total >= 55) return "medium";
  return "low";
}

/** Link hubs and social profiles are not the lead's own website. */
const NOT_OWN_SITE =
  /(linktr\.ee|beacons\.ai|lnk\.bio|linkin\.bio|bio\.link|campsite\.bio|taplink|later\.com|stan\.store|komi\.io|hoo\.be|snipfeed|solo\.to|carrd\.co|instagram\.com|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.com|twitter\.com|x\.com|linkedin\.com|threads\.net|wa\.me|whatsapp\.com|t\.me|amzn\.to|amazon\.)/i;
export const isOwnSite = (url: string | null | undefined) => !!url && !NOT_OWN_SITE.test(url);

const CREDENTIALS =
  /\b(founder|co-?founder|owner|ceo|director|certified|licensed|registered|accredited|award[- ]winning|dr\.|phd|msc|bsc|rd\b|cpt\b|nasm|ace[- ]certified|issa|ryt|board[- ]certified|\d+\+? years? (of )?experience)/i;

export function nicheMatches(text: string, niches: string[]): string[] {
  const t = text.toLowerCase();
  return niches.filter((n) => {
    const kw = n.trim().toLowerCase();
    return kw && new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(t);
  });
}

// ───────────────────────── creator factors ─────────────────────────

/** Heuristic red flags only: public metrics cannot prove fake followers. */
function authenticityFlags(i: ScoreInput): string[] {
  const m = i.metrics;
  if (m.sample_size < 3) return [];
  const flags: string[] = [];
  const typical = m.median_views ?? m.avg_views;
  if (i.followers && typical != null && typical / i.followers < 0.02) flags.push("views are under 2% of followers");
  if (m.engagement_rate != null && !m.engagement_estimated && m.engagement_rate > 0.3) flags.push(`unusually high engagement (${pct(m.engagement_rate)})`);
  if (i.followers && i.following && i.following > i.followers * 0.8) flags.push("following count is close to or above follower count");
  if (m.views_cv != null && m.views_cv < 0.08 && m.sample_size >= 5) flags.push("view counts are suspiciously uniform");
  return flags;
}

function credibility(i: ScoreInput): Part {
  const parts: string[] = [];
  let share = 0;
  if (isOwnSite(i.external_url)) {
    share += 0.35;
    parts.push("has its own website");
  }
  if (i.business_email) {
    share += 0.2;
    parts.push("public business email");
  }
  const cred = i.bio?.match(CREDENTIALS);
  if (cred) {
    share += 0.3;
    parts.push(`bio states “${cred[0]}”`);
  }
  const flags = authenticityFlags(i);
  if (i.metrics.sample_size >= 3 && !flags.length) {
    share += 0.15;
    parts.push("no red-flag patterns in public metrics");
  }
  share -= 0.1 * flags.length;
  const reason =
    (parts.length ? `Signals: ${parts.join(", ")}.` : "No credibility signals found.") +
    (flags.length ? ` Red flags (signals, not proof): ${flags.join("; ")}.` : "");
  return { share, reason, confidence: i.bio == null ? "insufficient_data" : "estimated" };
}

function relevance(text: string[], niche: string | null, c: Pick<ScoreConfig, "target_niches">): Part {
  if (!c.target_niches.length) return { share: 0.5, reason: "No target niches set in Settings — neutral.", confidence: "estimated" };
  const corpus = [niche ?? "", ...text].join(" \n ");
  if (!corpus.trim()) return { share: 0, reason: "No bio, niche or captions to match against.", confidence: "insufficient_data" };
  const hits = nicheMatches(corpus, c.target_niches);
  const nicheHit = niche ? nicheMatches(niche, c.target_niches).length > 0 : false;
  return {
    share: nicheHit ? 1 : hits.length >= 2 ? 0.85 : hits.length === 1 ? 0.6 : 0,
    reason: hits.length ? `Matches target niche keyword(s): ${hits.join(", ")}.` : "No target niche keywords found.",
    confidence: "estimated",
  };
}

function engagement(i: ScoreInput): Part {
  const er = i.metrics.engagement_rate;
  if (er == null) return { share: 0, reason: "No likes/comments data collected.", confidence: "insufficient_data" };
  if (i.metrics.engagement_estimated) {
    const share = er >= 0.06 ? 0.8 : er >= 0.03 ? 0.6 : er >= 0.015 ? 0.4 : er >= 0.007 ? 0.2 : 0;
    return { share, reason: `${pct(er)} engagement per follower (no view counts, so estimated).`, confidence: "estimated" };
  }
  const share = er >= 0.08 ? 1 : er >= 0.05 ? 0.8 : er >= 0.03 ? 0.55 : er >= 0.02 ? 0.35 : er >= 0.01 ? 0.15 : 0;
  return { share, reason: `${pct(er)} average (likes + comments) / views on recent posts.`, confidence: "measured" };
}

function consistency(i: ScoreInput, now: Date): Part {
  const { posts_last_30d: n, last_posted_at } = i.metrics;
  if (n == null || !last_posted_at) return { share: 0, reason: "Post dates not collected.", confidence: "insufficient_data" };
  const daysSince = Math.floor((now.getTime() - new Date(last_posted_at).getTime()) / 86_400_000);
  if (daysSince > 30) return { share: 0, reason: `Last post was ${daysSince} days ago — looks inactive.`, confidence: "measured" };
  const share = n >= 12 ? 1 : n >= 8 ? 0.8 : n >= 4 ? 0.6 : n >= 2 ? 0.3 : 0.1;
  const capped = n === i.metrics.sample_size; // every scraped post is in the window: the true count may be higher
  return { share, reason: `${n}${capped ? "+" : ""} posts in the last 30 days; last post ${daysSince}d ago.`, confidence: capped ? "estimated" : "measured" };
}

function monetization(i: ScoreInput): Part {
  const m = i.monetization;
  if (!m || !m.signals.length) return { share: 0, reason: "No evidence they sell anything yet (see the opportunity score's business factor).", confidence: "measured" };
  return { share: m.share, reason: `From the opportunity evidence: ${m.signals.join(", ")}.`, confidence: "measured" };
}

function presence(i: ScoreInput): Part {
  const parts: string[] = [];
  let share = 0;
  if (isOwnSite(i.external_url)) {
    share += 0.5;
    parts.push("own website");
  } else if (i.external_url) {
    share += 0.25;
    parts.push("link in bio");
  }
  if ((i.bio ?? "").trim().length >= 40) {
    share += 0.3;
    parts.push("complete bio");
  }
  if (i.display_name?.trim()) {
    share += 0.2;
    parts.push("display name");
  }
  return { share, reason: parts.length ? `Has: ${parts.join(", ")}.` : "Bare profile: no link, short bio.", confidence: "measured" };
}

function size(i: ScoreInput, c: ScoreConfig): Part {
  const f = i.followers;
  if (f == null) return { share: 0, reason: "Follower count not collected.", confidence: "insufficient_data" };
  const { min_followers: lo, max_followers: hi } = c;
  if (f >= lo && f <= hi) return { share: 1, reason: `${fmt(f)} followers is inside the ${fmt(lo)}–${fmt(hi)} target range.`, confidence: "measured" };
  if (f >= lo * 0.8 && f <= hi * 1.2) return { share: 0.5, reason: `${fmt(f)} followers is just outside the ${fmt(lo)}–${fmt(hi)} target range.`, confidence: "measured" };
  return { share: 0, reason: `${fmt(f)} followers is outside the ${fmt(lo)}–${fmt(hi)} target range.`, confidence: "measured" };
}

function contact(i: { business_email: string | null; phone?: string | null; external_url: string | null }): Part {
  if (i.business_email) return { share: 1, reason: "Public business email.", confidence: "measured" };
  if (i.phone) return { share: 0.6, reason: "Phone number only — no public email.", confidence: "measured" };
  if (isOwnSite(i.external_url)) return { share: 0.3, reason: "No email or phone; their website may have a contact form.", confidence: "measured" };
  return { share: 0, reason: "No public business contact found.", confidence: "measured" };
}

// ───────────────────────── assembly ─────────────────────────

/** Factors you can add your own evidence to (the others are measured from collected data). */
export const MANUAL_QUALITY_FACTORS: QualityFactorKey[] = ["credibility", "relevance", "monetization", "presence", "contact"];
const MANUAL_SHARE = { confirmed: 0.6, observed: 0.3, hypothesis: 0 } as const;

function assemble(parts: Partial<Record<QualityFactorKey, Part>>, config: ScoringConfig, manual: ScoreInput["manual"], warnings: string[]): ScoreBreakdown {
  const components: ScoreComponent[] = QUALITY_FACTORS.map(({ key, label }) => {
    const weight = config.quality[key];
    const p = parts[key];
    if (!p) return { key, label, max: weight, points: 0, reason: "Doesn't apply to this kind of lead.", confidence: "measured", applicable: false };
    let share = p.share;
    const evidence: NonNullable<ScoreComponent["evidence"]> = [];
    for (const e of manual ?? [])
      if (e.factor === key && e.category !== "hypothesis" && MANUAL_QUALITY_FACTORS.includes(key)) {
        share += MANUAL_SHARE[e.category];
        evidence.push({ category: e.category, excerpt: e.excerpt, url: e.url ?? null });
      }
    const reason = p.reason + (evidence.length ? ` Plus ${evidence.length} piece(s) of evidence you recorded.` : "");
    return { key, label, max: weight, points: scaled(share, weight), reason, confidence: p.confidence, applicable: weight > 0, ...(evidence.length ? { evidence } : {}) };
  });
  const total = totalOf(components.map((c) => ({ ...c, applicable: c.applicable !== false })));
  for (const c of components) if (c.applicable !== false && c.confidence === "insufficient_data") warnings.push(`${c.label}: ${c.reason}`);
  return { version: QUALITY_SCORE_VERSION, total, priority: priorityFor(total), components, warnings };
}

export function scoreCreator(input: ScoreInput, config: ScoreConfig): ScoreBreakdown {
  const now = config.now ?? new Date();
  return assemble(
    {
      credibility: credibility(input),
      relevance: relevance([input.bio ?? "", ...input.captions], input.niche, config),
      engagement: engagement(input),
      consistency: consistency(input, now),
      monetization: monetization(input),
      presence: presence(input),
      size: size(input, config),
      contact: contact(input),
    },
    config.scoring ?? DEFAULT_SCORING_CONFIG,
    input.manual,
    [],
  );
}

// ───────────────────────── Google Maps listings ─────────────────────────

export interface BusinessInput {
  niche: string | null;
  review_count: number | null;
  rating: number | null;
  business_email: string | null;
  phone: string | null;
  external_url: string | null;
  permanently_closed: boolean;
  manual?: ScoreInput["manual"];
}

/** Quality Score for a local business: established, well-reviewed, reachable, with a web presence to build on. */
export function scoreBusiness(i: BusinessInput, config: Omit<ScoreConfig, "min_followers" | "max_followers">): ScoreBreakdown {
  const n = i.review_count;
  const reviewShare = n == null ? 0 : n >= 300 ? 1 : n >= 100 ? 0.85 : n >= 50 ? 0.7 : n >= 20 ? 0.45 : n >= 5 ? 0.2 : 0;
  const ratingShare = i.rating == null || !n ? 0 : i.rating >= 4.5 ? 1 : i.rating >= 4 ? 0.65 : i.rating >= 3.5 ? 0.3 : 0;
  const credibility: Part =
    n == null
      ? { share: 0, reason: "Review count not collected.", confidence: "insufficient_data" }
      : {
          share: 0.7 * reviewShare + 0.3 * ratingShare,
          reason: `${n.toLocaleString("en")} Google reviews${i.rating != null && n ? `, ${i.rating.toFixed(1)}★ average` : ""}.`,
          confidence: "measured",
        };
  const monetization: Part = n
    ? { share: 1, reason: "Operating business with reviewing customers.", confidence: "measured" }
    : { share: 0.4, reason: "Listed business, but no reviews yet.", confidence: "estimated" };
  const presence: Part = isOwnSite(i.external_url)
    ? { share: 1, reason: "Lists its own website.", confidence: "measured" }
    : { share: 0.3, reason: "Google listing only — no website of its own.", confidence: "measured" };
  const warnings: string[] = [];
  if (!i.business_email) warnings.push("No public email: find one on their website or call.");
  const b = assemble(
    { credibility, relevance: relevance([], i.niche, config), monetization, presence, contact: contact(i) },
    config.scoring ?? DEFAULT_SCORING_CONFIG,
    i.manual,
    warnings,
  );
  if (i.permanently_closed) {
    b.total = 0;
    b.priority = "low";
    b.warnings.unshift("Listing is marked permanently closed.");
  }
  return b;
}
