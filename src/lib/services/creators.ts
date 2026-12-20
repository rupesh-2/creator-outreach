import type { SupabaseClient } from "@supabase/supabase-js";
import type { NormalizedCreator } from "@/lib/ingestion/normalize";
import { inferRegion } from "@/lib/ingestion/region";
import { aggregate, type AggregateMetrics } from "@/lib/scoring/metrics";
import { resolveScoringConfig } from "@/lib/scoring/config";
import { factorShare, prospectScore, type OpportunityBreakdown } from "@/lib/scoring/opportunity";
import { scoreBusiness, scoreCreator } from "@/lib/scoring/score";
import { PRE_CONTACT_STATUSES, type Creator, type CreatorPost, type CreatorStatus, type DataSource, type Settings } from "@/lib/types";
import { loadManualEvidence, rescoreOpportunity } from "./opportunity";
import { QUALITY_SCORE_VERSION, recordScore } from "./score-history";
import { getSettings } from "./settings";

export interface ImportSummary {
  inserted: number;
  updated: number;
  skippedDnc: number;
  failed: { handle: string; error: string }[];
  ids: string[];
}

/** Insert/update creators + posts with provenance, then (re)score each one. CRM fields are never overwritten. */
export async function upsertCreators(
  db: SupabaseClient,
  ownerId: string,
  items: NormalizedCreator[],
  source: DataSource,
  sourceRef: string | null,
): Promise<ImportSummary> {
  const settings = await getSettings(db, ownerId);
  const summary: ImportSummary = { inserted: 0, updated: 0, skippedDnc: 0, failed: [], ids: [] };
  const { data: dnc } = await db.from("do_not_contact").select("platform, handle, email").eq("owner_id", ownerId);
  const dncHandles = new Set((dnc ?? []).filter((d) => d.handle).map((d) => `${d.platform}:${d.handle.toLowerCase()}`));
  const dncEmails = new Set((dnc ?? []).filter((d) => d.email).map((d) => d.email.toLowerCase()));

  for (const c of items) {
    try {
      if (dncHandles.has(`${c.platform}:${c.handle}`) || (c.business_email && dncEmails.has(c.business_email))) {
        summary.skippedDnc++;
        continue;
      }
      const { data: existing } = await db
        .from("creators")
        .select("id")
        .eq("owner_id", ownerId)
        .eq("platform", c.platform)
        .eq("handle", c.handle)
        .maybeSingle();

      // CSV/manual rows have no platform location data: detect from bio + captions.
      const region = c.region ?? inferRegion({ bio: c.bio, displayName: c.display_name, captions: c.posts.map((p) => p.caption) });
      // Only overwrite profile fields with non-null new values so a sparse re-import doesn't erase data.
      const profile = Object.fromEntries(
        Object.entries({
          display_name: c.display_name,
          bio: c.bio,
          followers: c.followers,
          following: c.following,
          total_posts: c.total_posts,
          business_email: c.business_email,
          external_url: c.external_url,
          niche: c.niche,
          phone: c.business?.phone,
          address: c.business?.address,
          rating: c.business?.rating,
          review_count: c.business?.review_count,
          permanently_closed: c.business?.permanently_closed,
          raw: c.raw ?? null,
          country: region.country,
          country_evidence: region.country ? region.evidence : null,
          location_confidence: region.country ? region.confidence : null,
          language: region.language,
        }).filter(([, v]) => v !== null && v !== undefined),
      );
      const row = {
        owner_id: ownerId,
        platform: c.platform,
        handle: c.handle,
        profile_url: c.profile_url,
        ...profile,
        data_source: source,
        source_ref: sourceRef,
        collected_at: new Date().toISOString(),
      };
      const { data: saved, error } = await db.from("creators").upsert(row, { onConflict: "owner_id,platform,handle" }).select("id").single();
      if (error) throw error;
      if (existing) summary.updated++;
      else summary.inserted++;
      summary.ids.push(saved.id);

      if (c.posts.length) {
        const { error: pe } = await db.from("creator_posts").upsert(
          c.posts.map((p) => ({ ...p, owner_id: ownerId, creator_id: saved.id, data_source: source, collected_at: new Date().toISOString() })),
          { onConflict: "creator_id,url" },
        );
        if (pe) throw pe;
      }
      await rescoreCreator(db, ownerId, saved.id, settings, c.posts.length ? undefined : c.provided);
    } catch (e) {
      summary.failed.push({ handle: c.handle, error: (e as Error).message ?? String(e) });
    }
  }
  return summary;
}

/**
 * Recompute metrics and both scores for one lead: the Software Opportunity Score first (the Quality Score's
 * monetization factor reads its business evidence), then quality and the list-ordering prospect score.
 * A researched lead whose opportunity score reaches the "needs research" threshold becomes qualified.
 */
export async function rescoreCreator(
  db: SupabaseClient,
  ownerId: string,
  creatorId: string,
  settings?: Settings,
  provided?: NormalizedCreator["provided"],
) {
  settings ??= await getSettings(db, ownerId);
  const { data: c } = await db.from("creators").select("*").eq("id", creatorId).eq("owner_id", ownerId).single<Creator>();
  if (!c) throw new Error("Creator not found");
  const { data: posts } = await db
    .from("creator_posts")
    .select("posted_at, views, likes, comments, caption")
    .eq("creator_id", creatorId)
    .order("posted_at", { ascending: false, nullsFirst: false })
    .limit(30);
  const p = (posts ?? []) as Pick<CreatorPost, "posted_at" | "views" | "likes" | "comments" | "caption">[];

  let metrics: AggregateMetrics;
  if (p.length) {
    metrics = aggregate(p, c.followers);
  } else {
    // No post-level data — fall back to pre-aggregated values (CSV) or what's already stored.
    const src = provided ?? {};
    metrics = {
      avg_views: src.avg_views ?? c.avg_views,
      median_views: src.median_views ?? c.median_views,
      engagement_rate: src.engagement_rate ?? c.engagement_rate,
      engagement_estimated: false,
      posts_last_30d: src.posts_last_30d ?? c.posts_last_30d,
      last_posted_at: src.last_posted_at ?? c.last_posted_at,
      sample_size: src.posts_last_30d ?? 0,
      views_cv: null,
    };
  }

  const { data: latest } = await db
    .from("analyses")
    .select("result")
    .eq("creator_id", creatorId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const aiNiche: string | undefined = latest?.result?.niche?.value;

  const scoring = resolveScoringConfig(settings.scoring_config);
  const manual = await loadManualEvidence(db, creatorId);
  const opportunity = await rescoreOpportunity(db, ownerId, creatorId, { config: scoring, manual });

  const cfg = { target_niches: settings.target_niches, min_followers: settings.min_followers, max_followers: settings.max_followers, scoring };
  const breakdown =
    c.platform === "google_maps"
      ? scoreBusiness({ ...c, manual }, cfg)
      : scoreCreator(
          {
            followers: c.followers,
            following: c.following,
            bio: c.bio,
            niche: [c.niche, aiNiche].filter(Boolean).join(" · ") || null,
            display_name: c.display_name,
            business_email: c.business_email,
            phone: c.phone,
            external_url: c.external_url,
            captions: p.map((x) => x.caption ?? "").filter(Boolean),
            metrics,
            monetization: factorShare(opportunity, "business"),
            manual,
          },
          cfg,
        );

  const update: Partial<Creator> = {
    avg_views: metrics.avg_views,
    median_views: metrics.median_views,
    engagement_rate: metrics.engagement_rate,
    posts_last_30d: metrics.posts_last_30d,
    last_posted_at: metrics.last_posted_at,
    score: breakdown.total,
    priority: breakdown.priority,
    score_breakdown: breakdown,
    scored_at: new Date().toISOString(),
    prospect_score: prospectScore(opportunity.total, breakdown.total),
  };
  await db.from("creators").update(update).eq("id", creatorId).eq("owner_id", ownerId);
  if (c.score !== breakdown.total || c.score_breakdown?.version !== breakdown.version)
    await recordScore(db, ownerId, creatorId, "quality", QUALITY_SCORE_VERSION, breakdown.total, breakdown);

  if (c.status === "research_pending" && opportunity.total >= scoring.thresholds.research) await setStatus(db, ownerId, creatorId, "qualified", c.status);
  return { quality: breakdown, opportunity } satisfies { quality: typeof breakdown; opportunity: OpportunityBreakdown };
}

export async function setStatus(db: SupabaseClient, ownerId: string, creatorId: string, to: CreatorStatus, from?: CreatorStatus, body?: string) {
  if (from === undefined) {
    const { data } = await db.from("creators").select("status").eq("id", creatorId).eq("owner_id", ownerId).single();
    from = data?.status;
  }
  if (from === to) return;
  // Won/lost close the deal (closed_at feeds revenue and win-rate reporting); moving back out of them reopens it.
  const closing = to === "won" || to === "lost";
  const reopening = (from === "won" || from === "lost") && !closing;
  await db
    .from("creators")
    .update({ status: to, ...(closing ? { closed_at: new Date().toISOString() } : reopening ? { closed_at: null } : {}) })
    .eq("id", creatorId)
    .eq("owner_id", ownerId);
  await db.from("contact_events").insert({ owner_id: ownerId, creator_id: creatorId, type: "status_change", from_status: from, to_status: to, body });
}

const EARLY = PRE_CONTACT_STATUSES;
/** Move forward automatically only from early pipeline stages; never overwrite a manual later status. */
export async function advanceStatus(db: SupabaseClient, ownerId: string, creatorId: string, to: CreatorStatus) {
  const { data } = await db.from("creators").select("status").eq("id", creatorId).eq("owner_id", ownerId).single();
  if (!data) return;
  const from = data.status as CreatorStatus;
  if (!EARLY.includes(from)) return;
  if (EARLY.indexOf(to) !== -1 && EARLY.indexOf(to) <= EARLY.indexOf(from)) return;
  await setStatus(db, ownerId, creatorId, to, from);
}
