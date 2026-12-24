import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { contactPages, fetchWebPage, normalizeUrl, pickBusinessEmail, siteLooksDown } from "@/lib/ingestion/web";
import { resolveScoringConfig, type ScoringConfig } from "@/lib/scoring/config";
import { prospectScore, scoreOpportunity, type ManualEvidence, type OpportunityBreakdown } from "@/lib/scoring/opportunity";
import type { EvidenceRecord } from "@/lib/types";
import { recordScore } from "./score-history";
import { getSettings } from "./settings";

/** Link-in-bio hubs: their outbound links (store, booking, site) are the real evidence. */
const HUB = /(linktr\.ee|beacons\.ai|stan\.store|linkin\.bio|hoo\.be|campsite\.bio|bio\.link|lnk\.bio|msha\.ke|snipfeed\.co|tap\.bio|carrd\.co|withkoji\.com)/i;
/** Social networks and app stores: not the creator's own business pages. */
const SOCIAL = /(instagram\.com|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.me|twitter\.com|x\.com|threads\.net|pinterest\.|snapchat\.com|spotify\.com|apple\.com|apps\.apple|play\.google|wa\.me|whatsapp\.com|t\.me|discord\.(gg|com)|linkedin\.com|reddit\.com)/i;
const REFRESH_DAYS = 30;

/** URLs written in a bio ("stan.store/coach", "www.inkstudio.com"). */
const WEB_TLD = /\.(com|net|org|co|io|ai|app|store|shop|site|online|bio|link|page|me|ee|ly|gg|us|au|com\.au|net\.au|co\.uk|uk|ca|nz|studio|fitness|coach|art|ink|beauty|health|life|world|tv|so|to)$/i;

export function urlsInText(text: string | null | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const m of text.matchAll(/(?<![@\w])((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,})(\/[^\s)]*)?/gi)) {
    const host = m[1].replace(/^https?:\/\//i, "");
    // Only real web addresses: explicit scheme or www., or a known web TLD ("Mr.Smith" is not a URL).
    if (!/^https?:\/\//i.test(m[1]) && !/^www\./i.test(host) && !WEB_TLD.test(host)) continue;
    const u = normalizeUrl(m[0]);
    if (u && !SOCIAL.test(u)) out.push(u);
  }
  return out;
}

/**
 * Fetch the creator's public website / link-in-bio (and up to 2 non-social links from a link hub) into web_pages.
 * If the lead has no email, also looks for one there and on up to 2 contact/about pages of the same site.
 * Skips URLs fetched within the last 30 days unless `force`.
 */
export async function fetchCreatorWeb(db: SupabaseClient, ownerId: string, creatorId: string, opts: { force?: boolean } = {}) {
  const { data: c } = await db.from("creators").select("external_url, bio, business_email").eq("id", creatorId).eq("owner_id", ownerId).maybeSingle();
  if (!c) throw new Error("Creator not found");
  const roots = [...new Set([normalizeUrl(c.external_url), ...urlsInText(c.bio)].filter((u): u is string => !!u && !SOCIAL.test(u)))].slice(0, 3);
  if (!roots.length) return { fetched: 0, ok: 0, skipped: 0, emailFound: false, note: "No website or link-in-bio to research." };

  const { data: existing } = await db.from("web_pages").select("url, fetched_at").eq("creator_id", creatorId);
  const fresh = new Set(
    (existing ?? []).filter((p) => Date.now() - new Date(p.fetched_at).getTime() < REFRESH_DAYS * 86_400_000).map((p) => p.url),
  );

  let fetched = 0;
  let ok = 0;
  let skipped = 0;
  let emailFound = false;
  let needsEmail = !c.business_email;
  const contact = new Set<string>();
  const queue = [...roots];
  const seen = new Set<string>();
  while (queue.length && fetched < 5) {
    const url = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    if (!opts.force && fresh.has(url)) {
      skipped++;
      continue;
    }
    const page = await fetchWebPage(url);
    fetched++;
    if (page.status === "ok") ok++;
    await db.from("web_pages").upsert(
      {
        owner_id: ownerId,
        creator_id: creatorId,
        url,
        final_url: page.final_url,
        status: page.status,
        title: page.title,
        text: page.text,
        links: page.links,
        error: page.error,
        fetched_at: new Date().toISOString(),
      },
      { onConflict: "creator_id,url" },
    );
    if (needsEmail && (roots.includes(url) || contact.has(url))) {
      const site = page.final_url ?? url;
      const email = pickBusinessEmail(page.emails, site);
      if (email) {
        needsEmail = false;
        emailFound = await saveFoundEmail(db, ownerId, creatorId, email);
      } else if (page.status === "ok" && roots.includes(url) && !HUB.test(site)) {
        const more = contactPages(page, site);
        more.forEach((u) => contact.add(u));
        queue.unshift(...more);
      }
    }
    // Follow a link hub one level to the creator's own store/booking/site.
    if (page.status === "ok" && HUB.test(page.final_url ?? url) && roots.includes(url)) {
      const outbound = page.links.filter((l) => /^https?:/i.test(l) && !SOCIAL.test(l) && !HUB.test(l)).slice(0, 2);
      queue.push(...outbound);
    }
  }
  return { fetched, ok, skipped, emailFound, note: null as string | null };
}

/** Fills an empty business email; never replaces one, and never brings back an address that opted out. */
async function saveFoundEmail(db: SupabaseClient, ownerId: string, creatorId: string, email: string): Promise<boolean> {
  const { data: dnc, error: dncError } = await db.from("do_not_contact").select("id").eq("owner_id", ownerId).eq("email", email).limit(1);
  if (dncError) throw dncError;
  if (dnc?.length) return false;
  const { data, error } = await db.from("creators").update({ business_email: email }).eq("id", creatorId).eq("owner_id", ownerId).is("business_email", null).select("id");
  if (error) throw error;
  return !!data?.length;
}

/** Evidence you recorded for a lead, oldest first. Empty before migration 0006 (no table yet). */
export async function loadManualEvidence(db: SupabaseClient, creatorId: string): Promise<ManualEvidence[]> {
  const { data, error } = await db
    .from("evidence")
    .select("factor, category, signal, excerpt, url, evidence_date, source")
    .eq("creator_id", creatorId)
    .order("created_at", { ascending: true });
  if (error) {
    if (/evidence/.test(error.message)) return [];
    throw error;
  }
  return ((data ?? []) as Pick<EvidenceRecord, "factor" | "category" | "signal" | "excerpt" | "url" | "evidence_date" | "source">[]).map((e) => ({
    factor: e.factor,
    category: e.category,
    signal: e.signal,
    excerpt: e.excerpt,
    url: e.url,
    date: e.evidence_date,
    source: e.source,
  }));
}

export interface ScoringContext {
  config?: ScoringConfig;
  manual?: ManualEvidence[];
}

/**
 * Recompute the Software Opportunity Score from everything stored for the lead. Prefer rescoreCreator, which also
 * refreshes the Quality Score (its monetization factor reads this score's business evidence).
 */
export async function rescoreOpportunity(db: SupabaseClient, ownerId: string, creatorId: string, ctx: ScoringContext = {}): Promise<OpportunityBreakdown> {
  const [{ data: c }, { data: posts }, { data: pages }, { data: adj }, config, manual] = await Promise.all([
    db.from("creators").select("platform, niche, review_count, raw, bio, external_url, business_email, followers, engagement_rate, score, opportunity_score, opportunity_breakdown").eq("id", creatorId).eq("owner_id", ownerId).single(),
    db.from("creator_posts").select("caption, url, posted_at").eq("creator_id", creatorId).order("posted_at", { ascending: false, nullsFirst: false }).limit(30),
    db.from("web_pages").select("url, final_url, text, links, status, error").eq("creator_id", creatorId),
    db.from("score_adjustments").select("delta").eq("creator_id", creatorId).eq("score", "opportunity"),
    ctx.config ?? getSettings(db, ownerId).then((st) => resolveScoringConfig(st.scoring_config)),
    ctx.manual ?? loadManualEvidence(db, creatorId),
  ]);
  if (!c) throw new Error("Creator not found");
  const fetched = pages ?? [];
  const okPages = fetched.filter((p) => p.status === "ok");
  const raw = (c.raw ?? {}) as { bookingLinks?: string[]; reserveTableUrl?: string | null; listedWebsite?: string | null };
  const breakdown = scoreOpportunity({
    config,
    manual,
    listing:
      c.platform === "google_maps"
        ? {
            category: c.niche,
            reviewCount: c.review_count,
            hasWebsite: !!c.external_url,
            listedWebsite: raw.listedWebsite,
            websiteFailed: !!c.external_url && siteLooksDown(fetched),
            bookingLinks: [...(raw.bookingLinks ?? []), ...(raw.reserveTableUrl ? [raw.reserveTableUrl] : [])],
          }
        : undefined,
    bio: c.bio,
    externalUrl: c.external_url,
    businessEmail: c.business_email,
    followers: c.followers,
    engagementRate: c.engagement_rate,
    captions: (posts ?? []).filter((p) => p.caption).map((p) => ({ text: p.caption as string, url: p.url, date: p.posted_at?.slice(0, 10) ?? null })),
    pages: okPages.map((p) => ({ url: p.final_url ?? p.url, text: p.text, links: (p.links as string[]) ?? [] })),
    adjustment: (adj ?? []).reduce((a, r) => a + r.delta, 0),
  });
  await db
    .from("creators")
    .update({
      opportunity_score: breakdown.total,
      opportunity_priority: breakdown.priority,
      opportunity_breakdown: breakdown,
      opportunity_scored_at: new Date().toISOString(),
      prospect_score: prospectScore(breakdown.total, c.score),
    })
    .eq("id", creatorId)
    .eq("owner_id", ownerId);
  const prevVersion = (c.opportunity_breakdown as { version?: number } | null)?.version;
  if (c.opportunity_score !== breakdown.total || prevVersion !== breakdown.version)
    await recordScore(db, ownerId, creatorId, "opportunity", breakdown.version, breakdown.total, breakdown);
  return breakdown;
}
