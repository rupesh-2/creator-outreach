import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import {
  channelsFromYoutubeSearch,
  getDatasetItems,
  getRun,
  handlesFromHashtagItems,
  hashtagInput,
  mapsInput,
  normalizeApifyItems,
  normalizeMapsItems,
  normalizeYoutubeItems,
  profileInput,
  startActorRun,
  youtubeChannelInput,
  youtubeSearchInput,
} from "@/lib/ingestion/apify";
import { inTargetRegion } from "@/lib/ingestion/region";
import { analyzeCreator, generateOutreach, reviewDrafts, type OutreachOptions } from "@/lib/services/ai";
import { rescoreCreator, upsertCreators, type ImportSummary } from "@/lib/services/creators";
import { OutreachBlocked, sendApprovedEmail } from "@/lib/services/crm";
import { fetchCreatorWeb } from "@/lib/services/opportunity";
import { getSettings } from "@/lib/services/settings";
import { availableChannels } from "@/lib/ai/outreach";
import { PRE_CONTACT_STATUSES, type Creator, type Platform, type Settings } from "@/lib/types";
import { QUEUE_TARGET, pickLeads } from "@/lib/outreach/queue";
import { truncate } from "@/lib/text";
import { AI_DISABLED_MESSAGE, EMAIL_MANUAL_MESSAGE, SCRAPING_DISABLED_MESSAGE, allowedEmails, isEmailAllowed, modes } from "@/lib/modes";

export type JobType =
  | "apify_profiles"
  | "apify_hashtag"
  | "apify_maps"
  | "apify_youtube_search"
  | "apify_youtube_channels"
  | "analyze"
  | "outreach"
  | "send_email"
  | "fetch_web"
  | "review";

const APIFY_JOBS: JobType[] = ["apify_profiles", "apify_hashtag", "apify_maps", "apify_youtube_search", "apify_youtube_channels"];

export interface Job {
  id: string;
  owner_id: string;
  type: JobType;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

export async function enqueue(db: SupabaseClient, ownerId: string, type: JobType, payload: Record<string, unknown>, delaySec = 0) {
  const { error } = await db.from("jobs").insert({
    owner_id: ownerId,
    type,
    payload,
    run_after: new Date(Date.now() + delaySec * 1000).toISOString(),
  });
  if (error) throw error;
}

/** Returned by a handler to re-check later without consuming a retry (e.g. waiting for an Apify run). */
class Reschedule {
  constructor(
    readonly payload: Record<string, unknown>,
    readonly delaySec: number,
  ) {}
}

const MAX_POLLS = 40; // ~30 minutes at 45s

async function runApify(db: SupabaseClient, job: Job, actor: string, input: unknown): Promise<unknown[] | Reschedule> {
  const token = env.apifyToken();
  if (!token) throw new Error("APIFY_TOKEN is not set");
  const p = job.payload;
  if (!p.runId) {
    const { runId } = await startActorRun(token, actor, input, env.apifyMaxUsdPerRun());
    return new Reschedule({ ...p, runId, polls: 0 }, 45);
  }
  const run = await getRun(token, String(p.runId));
  if (run.status === "SUCCEEDED") return getDatasetItems(token, run.datasetId);
  if (["READY", "RUNNING"].includes(run.status)) {
    const polls = Number(p.polls ?? 0) + 1;
    if (polls > MAX_POLLS) throw new Error(`Apify run ${p.runId} still ${run.status} after ${MAX_POLLS} checks`);
    return new Reschedule({ ...p, polls }, 45);
  }
  throw new Error(`Apify run ${p.runId} ended with status ${run.status}`);
}

/**
 * After an import: queue AI analysis (only in target countries, only if AI is on) and website research for every
 * lead with a site. Website research is free and feeds the Software Opportunity Score.
 */
async function afterImport(db: SupabaseClient, owner: string, jobId: string, settings: Settings, summary: ImportSummary, autoAnalyze: boolean) {
  const targets = settings.target_countries ?? [];
  const { data: rows } = await db.from("creators").select("id, country, language, external_url, bio").in("id", summary.ids);
  let skippedRegion = 0;
  for (const r of rows ?? []) {
    if (!inTargetRegion(r, targets)) {
      skippedRegion++;
      continue;
    }
    if (autoAnalyze && modes().ai !== "disabled") await enqueue(db, owner, "analyze", { creatorId: r.id, parentId: jobId });
    if (r.external_url || /\.[a-z]{2,}\//i.test(r.bio ?? "")) await enqueue(db, owner, "fetch_web", { creatorId: r.id, parentId: jobId });
  }
  return { ...summary, skippedRegion };
}

/** A job that can't succeed under the current configuration: fail it now instead of retrying. */
const final = (message: string) => Object.assign(new Error(message), { retryable: false });

async function handle(db: SupabaseClient, job: Job): Promise<unknown> {
  const owner = job.owner_id;
  const p = job.payload;
  const mode = modes();
  if (APIFY_JOBS.includes(job.type) && mode.scraping !== "apify") throw final(SCRAPING_DISABLED_MESSAGE);
  if ((job.type === "analyze" || job.type === "outreach") && mode.ai === "disabled") throw final(AI_DISABLED_MESSAGE);
  switch (job.type) {
    case "apify_profiles": {
      const settings = await getSettings(db, owner);
      const platform = p.platform as Platform;
      const actor = platform === "instagram" ? settings.apify_instagram_actor : settings.apify_tiktok_actor;
      const items = await runApify(db, job, actor, profileInput(platform, p.handles as string[]));
      if (items instanceof Reschedule) return items;
      const creators = normalizeApifyItems(platform, items as Record<string, unknown>[]);
      const summary = await upsertCreators(db, owner, creators, "apify", `apify:${p.runId}`);
      return afterImport(db, owner, job.id, settings, summary, !!p.autoAnalyze);
    }
    case "apify_maps": {
      const settings = await getSettings(db, owner);
      const max = Math.min(Number(p.max ?? 50), settings.apify_max_results);
      const items = await runApify(db, job, settings.apify_maps_actor, mapsInput(String(p.search), String(p.location), max, !!p.contacts, !!p.noWebsite));
      if (items instanceof Reschedule) return items;
      const leads = normalizeMapsItems(items as Record<string, unknown>[]).filter((b) => !b.business?.permanently_closed);
      const summary = await upsertCreators(db, owner, leads, "apify", `apify:${p.runId}`);
      return { search: `${p.search} in ${p.location}`, ...(await afterImport(db, owner, job.id, settings, summary, !!p.autoAnalyze)) };
    }
    case "apify_youtube_search": {
      const settings = await getSettings(db, owner);
      const queries = p.queries as string[];
      const items = await runApify(db, job, settings.apify_youtube_search_actor, youtubeSearchInput(queries, Number(p.perQuery ?? 20)));
      if (items instanceof Reschedule) return items;
      const channels = channelsFromYoutubeSearch(items as Record<string, unknown>[]);
      const maxNew = Math.min(Number(p.maxChannels ?? 25), settings.apify_max_results);
      // Skip channels we already have: no need to pay to collect them again.
      const { data: known } = await db.from("creators").select("profile_url").eq("owner_id", owner).eq("platform", "youtube");
      const knownUrls = new Set((known ?? []).map((k) => k.profile_url));
      const fresh = channels.filter((u) => !knownUrls.has(u)).slice(0, maxNew);
      if (fresh.length) await enqueue(db, owner, "apify_youtube_channels", { channels: fresh, autoAnalyze: !!p.autoAnalyze, parentId: job.id });
      return { found: channels.length, queuedForEnrichment: fresh.length };
    }
    case "apify_youtube_channels": {
      const settings = await getSettings(db, owner);
      const items = await runApify(db, job, settings.apify_youtube_channel_actor, youtubeChannelInput(p.channels as string[]));
      if (items instanceof Reschedule) return items;
      const channels = normalizeYoutubeItems(items as Record<string, unknown>[]);
      const summary = await upsertCreators(db, owner, channels, "apify", `apify:${p.runId}`);
      return afterImport(db, owner, job.id, settings, summary, !!p.autoAnalyze);
    }
    case "apify_hashtag": {
      const platform = p.platform as Platform;
      const actor = String(p.actor);
      const items = await runApify(db, job, actor, hashtagInput(platform, p.hashtags as string[], Number(p.limit ?? 100)));
      if (items instanceof Reschedule) return items;
      const handles = handlesFromHashtagItems(items as Record<string, unknown>[]);
      const { data: known } = await db.from("creators").select("handle").eq("owner_id", owner).eq("platform", platform).in("handle", handles);
      const knownSet = new Set((known ?? []).map((k) => k.handle));
      const fresh = handles.filter((h) => !knownSet.has(h)).slice(0, Number(p.maxNew ?? 50));
      if (fresh.length) await enqueue(db, owner, "apify_profiles", { platform, handles: fresh, autoAnalyze: !!p.autoAnalyze, parentId: job.id });
      return { found: handles.length, queuedForEnrichment: fresh.length };
    }
    case "analyze": {
      const out = await analyzeCreator(db, owner, String(p.creatorId));
      const autoDraft = await maybeQueueDraft(db, owner, String(p.creatorId), job.id, !!p.relaxed);
      return { ...out, autoDraft };
    }
    case "outreach":
      // A rewrite only replaces the draft it was asked about: if you decided on it meanwhile, leave it alone.
      if (p.reviseBatchId) {
        const { count } = await db
          .from("messages")
          .select("id", { count: "exact", head: true })
          .eq("owner_id", owner)
          .eq("batch_id", String(p.reviseBatchId))
          .eq("kind", "initial")
          .eq("channel", "email")
          .eq("state", "draft");
        if (!count) return { skipped: "the draft was already sent, skipped or replaced" };
      }
      return generateOutreach(db, owner, String(p.creatorId), p.options as unknown as OutreachOptions);
    case "review": {
      const { revise, ...out } = { revise: null, ...(await reviewDrafts(db, owner, String(p.creatorId))) };
      if (revise) await enqueue(db, owner, "outreach", { creatorId: p.creatorId, options: revise.options, reviseBatchId: revise.batchId, auto: true, parentId: job.id });
      return { ...out, rewriting: !!revise };
    }
    case "fetch_web": {
      const creatorId = String(p.creatorId);
      const web = await fetchCreatorWeb(db, owner, creatorId, { force: !!p.force });
      const { opportunity: opp, quality } = await rescoreCreator(db, owner, creatorId);
      return { ...web, opportunity: opp.total, priority: opp.priority, quality: quality.total };
    }
    case "send_email": {
      if (mode.email !== "resend") return { skipped: EMAIL_MANUAL_MESSAGE };
      const messageId = String(p.messageId);
      const { data: m } = await db.from("messages").select("state").eq("id", messageId).eq("owner_id", owner).maybeSingle();
      // Discarded, edited back to draft, or already sent by hand: nothing to do.
      if (!m || m.state !== "approved") return { skipped: `message is ${m?.state ?? "deleted"}` };
      try {
        await sendApprovedEmail(db, owner, messageId);
        return { sent: true };
      } catch (e) {
        if (e instanceof OutreachBlocked && /Daily email limit/.test(e.message)) return new Reschedule(p, 3600); // wait for the 24h window
        if (e instanceof OutreachBlocked) throw Object.assign(new Error(e.message), { retryable: false }); // DNC, already contacted, no address…
        throw e; // Resend/network: retry with backoff
      }
    }
    default:
      throw new Error(`Unknown job type ${job.type}`);
  }
}

/** Queue an approved email to go out automatically after `delaySec` (a short window to discard it). No-op if already queued. */
export async function queueEmailSend(db: SupabaseClient, owner: string, messageId: string, creatorId: string, delaySec = 30) {
  const { count } = await db
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("owner_id", owner)
    .eq("type", "send_email")
    .eq("payload->>messageId", messageId)
    .in("status", ["queued", "running"]);
  if (count) return false;
  await enqueue(db, owner, "send_email", { messageId, creatorId }, delaySec);
  return true;
}

const DRAFTABLE: string[] = ["discovered", "research_pending", "qualified", "opportunity_identified"];

/**
 * Auto-draft pipeline: once a creator is analysed, queue outreach drafts if they score high enough
 * and haven't been drafted or contacted yet. Drafts go to the review queue — nothing is sent.
 * `relaxed` (the Overview top-up) also accepts lower scores and unknown countries: you decide on each one there.
 * Returns why it did or didn't queue, for the job result.
 */
export async function maybeQueueDraft(db: SupabaseClient, owner: string, creatorId: string, parentId?: string, relaxed = false): Promise<string> {
  if (modes().ai === "disabled") return "AI disabled";
  const settings = await getSettings(db, owner);
  if (!settings.auto_draft) return "off";
  const { data: c } = await db.from("creators").select("score, status, country, language, platform, business_email").eq("id", creatorId).eq("owner_id", owner).maybeSingle();
  if (!c) return "creator not found";
  // Nothing to draft for until there's a way to reach them (it would only fail): they show under "Needs contact info".
  if (!availableChannels(c as Creator).length) return "no email or messaging channel yet";
  if (!inTargetRegion(c, settings.target_countries ?? []) && !(relaxed && !c.country)) return `outside target countries (${c.country ?? "unknown"})`;
  if (!relaxed && (c.score == null || c.score < settings.auto_draft_min_score)) return `score ${c.score ?? "—"} below ${settings.auto_draft_min_score}`;
  if (!DRAFTABLE.includes(c.status)) return `status ${c.status}`;
  const [{ count: msgs }, { count: jobs }] = await Promise.all([
    db.from("messages").select("id", { count: "exact", head: true }).eq("creator_id", creatorId).eq("owner_id", owner).neq("state", "discarded"),
    db
      .from("jobs")
      .select("id", { count: "exact", head: true })
      .eq("owner_id", owner)
      .eq("type", "outreach")
      .eq("payload->>creatorId", creatorId)
      .in("status", ["queued", "running"]),
  ]);
  if (msgs || jobs) return "already drafted";
  await enqueue(db, owner, "outreach", {
    creatorId,
    options: { proposition: settings.auto_draft_proposition, includeBudget: settings.auto_draft_include_budget, auto: true },
    auto: true,
    ...(parentId ? { parentId } : {}),
  });
  return "queued";
}

/**
 * Keep the Overview queue full without anyone picking leads: when fewer than QUEUE_TARGET first emails are waiting
 * or being written, queue drafts for the best uncontacted leads with an email (analysing them first if needed).
 * Never approves or sends. A lead you skipped stays "ready for review", so it isn't drafted again.
 */
export async function topUpDrafts(db: SupabaseClient, owner: string, target = QUEUE_TARGET): Promise<number> {
  if (modes().ai === "disabled") return 0;
  const settings = await getSettings(db, owner);
  if (!settings.auto_draft) return 0;

  const [{ count: waiting }, { data: recent, error: jobsError }] = await Promise.all([
    // Only drafts Overview can show: AI batches include an email draft even for leads without an address.
    db
      .from("messages")
      .select("id, creators!inner(id)", { count: "exact", head: true })
      .eq("owner_id", owner)
      .eq("state", "draft")
      .eq("kind", "initial")
      .eq("channel", "email")
      .in("creators.status", PRE_CONTACT_STATUSES)
      .not("creators.business_email", "is", null),
    db
      .from("jobs")
      .select("type, status, creatorId:payload->>creatorId, reviseBatchId:payload->>reviseBatchId")
      .eq("owner_id", owner)
      .in("type", ["analyze", "outreach"])
      .or(`status.in.(queued,running),created_at.gte."${new Date(Date.now() - 7 * 86_400_000).toISOString()}"`)
      .order("created_at", { ascending: false })
      .limit(1000),
  ]);
  if (jobsError) throw jobsError;
  const jobs = (recent ?? []) as { type: string; status: string; creatorId: string; reviseBatchId: string | null }[];
  const active = new Set(jobs.filter((j) => ["queued", "running"].includes(j.status) && !j.reviseBatchId).map((j) => j.creatorId));
  // Don't spend free AI quota over and over on a lead whose job keeps failing.
  const tried = new Set(jobs.filter((j) => j.status === "failed" || j.type === "outreach").map((j) => j.creatorId));
  let need = target - (waiting ?? 0) - active.size;
  if (need <= 0) return 0;

  const { data: leads, error } = await db
    .from("creators")
    .select("id, country, score")
    .eq("owner_id", owner)
    .in("status", DRAFTABLE)
    .is("last_contacted_at", null)
    .not("business_email", "is", null)
    .order("score", { ascending: false, nullsFirst: false })
    .limit(1000);
  if (error) throw error;
  let queued = 0;
  for (const c of pickLeads(leads ?? [], settings.auto_draft_min_score, settings.target_countries ?? [])) {
    if (need <= 0) break;
    if (active.has(c.id) || tried.has(c.id)) continue;
    const { count: analysed } = await db.from("analyses").select("id", { count: "exact", head: true }).eq("owner_id", owner).eq("creator_id", c.id);
    // The analyze job queues the draft itself when it finishes.
    if (!analysed) await enqueue(db, owner, "analyze", { creatorId: c.id, auto: true, relaxed: true });
    else if ((await maybeQueueDraft(db, owner, c.id, undefined, true)) !== "queued") continue;
    need--;
    queued++;
  }
  return queued;
}

const STALE_RUNNING_MS = 15 * 60_000;

/**
 * A run that is killed mid-job (e.g. Vercel's 300s function limit) leaves jobs marked "running" forever.
 * Put any running longer than 15 minutes back in the queue, or fail them if they're out of attempts.
 * The updates are guarded on the old updated_at, so a job a live runner touches meanwhile is left alone.
 */
export async function reclaimStaleJobs(db: SupabaseClient, ownerId?: string, staleMs = STALE_RUNNING_MS) {
  let q = db
    .from("jobs")
    .select("id, attempts, max_attempts, updated_at")
    .eq("status", "running")
    .lt("updated_at", new Date(Date.now() - staleMs).toISOString());
  if (ownerId) q = q.eq("owner_id", ownerId);
  const { data } = await q;
  let reclaimed = 0;
  for (const j of data ?? []) {
    const outOfAttempts = j.attempts >= j.max_attempts;
    const { count } = await db
      .from("jobs")
      .update(
        outOfAttempts
          ? { status: "failed", last_error: "Stopped: the run processing it was interrupted (out of attempts)" }
          : { status: "queued", last_error: "Run was interrupted; retrying", run_after: new Date().toISOString() },
        { count: "exact" },
      )
      .eq("id", j.id)
      .eq("status", "running")
      .eq("updated_at", j.updated_at);
    reclaimed += count ?? 0;
  }
  return reclaimed;
}

/** Claims and runs jobs until the time budget is spent. Safe to run concurrently (SKIP LOCKED). */
export async function runJobs(
  db: SupabaseClient,
  opts: { ownerId?: string; budgetMs?: number; batch?: number; /** keep going while queued jobs come due inside the budget (daily cron) */ waitForDue?: boolean } = {},
) {
  const deadline = Date.now() + (opts.budgetMs ?? 240_000);
  await reclaimStaleJobs(db, opts.ownerId);
  // Invite-only: jobs inserted by an account outside ALLOWED_EMAILS (e.g. via the public API) never spend keys.
  const ownerOk = new Map<string, boolean>();
  const isAllowedOwner = async (ownerId: string) => {
    if (!allowedEmails().length) return true;
    if (!ownerOk.has(ownerId)) {
      const { data } = await db.auth.admin.getUserById(ownerId);
      ownerOk.set(ownerId, isEmailAllowed(data?.user?.email));
    }
    return ownerOk.get(ownerId)!;
  };
  let processed = 0;
  let failed = 0;
  let waiting = 0;
  while (Date.now() < deadline) {
    const { data: jobs, error } = await db.rpc("claim_jobs", { n: opts.batch ?? 3, p_owner: opts.ownerId ?? null });
    if (error) throw error;
    if (!jobs?.length) {
      // Daily cron: an Apify run re-checks ~45s after starting. Wait for the next job that comes due within the
      // budget instead of leaving it for tomorrow. Jobs waiting on LLM quota (hours away) end the run.
      if (!opts.waitForDue) break;
      let next = db.from("jobs").select("run_after").eq("status", "queued").order("run_after").limit(1);
      if (opts.ownerId) next = next.eq("owner_id", opts.ownerId);
      const { data: due } = await next;
      const wait = due?.[0] ? new Date(due[0].run_after).getTime() - Date.now() : Infinity;
      if (wait > deadline - Date.now() - 15_000) break; // not enough time left to run it
      await new Promise((r) => setTimeout(r, Math.max(wait, 1_000)));
      continue;
    }
    await Promise.all(
      (jobs as Job[]).map(async (job) => {
        try {
          if (!(await isAllowedOwner(job.owner_id))) throw final("Account is not on the invite list (ALLOWED_EMAILS).");
          const out = await handle(db, job);
          if (out instanceof Reschedule) {
            await db
              .from("jobs")
              .update({ status: "queued", payload: out.payload, attempts: job.attempts - 1, run_after: new Date(Date.now() + out.delaySec * 1000).toISOString() })
              .eq("id", job.id)
              .eq("status", "running");
            waiting++;
          } else {
            // Guarded on "running": if the user cancelled it meanwhile, keep it cancelled.
            await db.from("jobs").update({ status: "done", result: out ?? null, last_error: null }).eq("id", job.id).eq("status", "running");
            processed++;
          }
        } catch (e) {
          const msg = truncate(String((e as Error)?.message ?? e), 1000);
          const limited = e as { rateLimited?: boolean; retryAfterMs?: number };
          if (limited?.rateLimited) {
            // Out of free quota: wait it out without using up an attempt.
            await db
              .from("jobs")
              .update({ status: "queued", attempts: job.attempts - 1, last_error: msg, run_after: new Date(Date.now() + Math.max(limited.retryAfterMs ?? 0, 60_000)).toISOString() })
              .eq("id", job.id)
              .eq("status", "running");
            waiting++;
            return;
          }
          // Config errors (missing API key etc.) won't fix themselves: fail now instead of burning retries.
          const retryable = (e as { retryable?: boolean })?.retryable !== false && !/ is not set$/.test(msg);
          const final = !retryable || job.attempts >= job.max_attempts;
          await db
            .from("jobs")
            .update({
              status: final ? "failed" : "queued",
              last_error: msg,
              run_after: new Date(Date.now() + 30_000 * 2 ** job.attempts).toISOString(),
            })
            .eq("id", job.id)
            .eq("status", "running");
          failed++;
        }
      }),
    );
  }
  return { processed, failed, waiting };
}
