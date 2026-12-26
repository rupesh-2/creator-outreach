"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { unstable_rethrow } from "next/navigation";
import type { ActionResult } from "@/lib/action-result";
import { parseCreatorsCsv } from "@/lib/ingestion/csv";
import { cleanHandle, num, parsePlatform, profileUrl, rate, isoDate } from "@/lib/ingestion/normalize";
import { enqueue, queueEmailSend, runJobs, topUpDrafts } from "@/lib/jobs/runner";
import { analyzeCreator, generateOutreach, queueReview } from "@/lib/services/ai";
import { rescoreCreator, setStatus, upsertCreators } from "@/lib/services/creators";
import { OutreachBlocked, addToDoNotContact, approveMessage, logReply, markSentManually, recordDemoShared, sendApprovedEmail } from "@/lib/services/crm";
import { integrations } from "@/lib/env";
import { AI_DISABLED_MESSAGE, SCRAPING_DISABLED_MESSAGE, modes } from "@/lib/modes";
import { fetchCreatorWeb } from "@/lib/services/opportunity";
import { getSettings } from "@/lib/services/settings";
import { acceptProposal, createProposal, declineProposal, markProposalSent, withdrawProposal } from "@/lib/services/proposals";
import { OPPORTUNITY_FACTORS, QUALITY_FACTORS, resolveScoringConfig } from "@/lib/scoring/config";
import { MANUAL_QUALITY_FACTORS } from "@/lib/scoring/score";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireUser } from "@/lib/supabase/server";
import { CREATOR_STATUSES, type Creator, type CreatorStatus, type MessageChannel } from "@/lib/types";

type Ctx = Awaited<ReturnType<typeof requireUser>>;

/** Auth + error wrapper: every action verifies the session and returns a toast-able result. */
function action(fn: (ctx: Ctx, fd: FormData) => Promise<string | void>) {
  return async (_prev: ActionResult | null, fd: FormData): Promise<ActionResult> => {
    try {
      const ctx = await requireUser();
      const message = await fn(ctx, fd);
      revalidatePath("/", "layout");
      return { ok: true, message: message ?? undefined };
    } catch (e) {
      unstable_rethrow(e);
      console.error(e);
      const msg = e instanceof OutreachBlocked ? e.message : ((e as Error)?.message ?? "Something went wrong");
      return { ok: false, message: msg };
    }
  };
}

const s = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v.trim() : "";
};

// ───────────────────────── ingestion ─────────────────────────

export const importCsv = action(async ({ supabase, user }, fd) => {
  const file = fd.get("file");
  if (!(file instanceof File) || !file.size) throw new Error("Choose a CSV file.");
  if (file.size > 5_000_000) throw new Error("CSV is larger than 5 MB — split it up.");
  const { creators, errors } = parseCreatorsCsv(await file.text());
  if (!creators.length) throw new Error(errors[0] ?? "No valid rows found.");
  const r = await upsertCreators(supabase, user.id, creators, "csv", file.name);
  return `Imported ${r.inserted} new, updated ${r.updated}${r.skippedDnc ? `, skipped ${r.skippedDnc} on do-not-contact` : ""}${
    r.failed.length ? `, ${r.failed.length} failed (${r.failed[0].error})` : ""
  }${errors.length ? `. ${errors.length} row issue(s): ${errors[0]}` : ""}.`;
});

export const addCreatorManual = action(async ({ supabase, user }, fd) => {
  const platform = parsePlatform(s(fd, "platform"));
  const handle = cleanHandle(s(fd, "handle"));
  if (!platform || !handle) throw new Error("Platform and handle are required.");
  const r = await upsertCreators(
    supabase,
    user.id,
    [
      {
        platform,
        handle,
        profile_url: profileUrl(platform, handle),
        display_name: s(fd, "display_name") || null,
        bio: s(fd, "bio") || null,
        followers: num(s(fd, "followers")),
        following: null,
        total_posts: null,
        business_email: s(fd, "business_email").toLowerCase() || null,
        external_url: s(fd, "external_url") || null,
        niche: s(fd, "niche") || null,
        posts: [],
        provided: {
          median_views: num(s(fd, "median_views")),
          engagement_rate: rate(s(fd, "engagement_rate")),
          posts_last_30d: num(s(fd, "posts_last_30d")),
          last_posted_at: isoDate(s(fd, "last_posted_at")),
        },
      },
    ],
    "manual",
    "manual entry",
  );
  if (r.skippedDnc) throw new OutreachBlocked(`@${handle} is on the do-not-contact list.`);
  if (r.failed.length) throw new Error(r.failed[0].error);
  return `${r.inserted ? "Added" : "Updated"} @${handle}.`;
});

export const queueApifyProfiles = action(async ({ supabase, user }, fd) => {
  if (modes().scraping !== "apify") throw new OutreachBlocked(SCRAPING_DISABLED_MESSAGE);
  const platform = parsePlatform(s(fd, "platform"));
  const handles = [...new Set(s(fd, "handles").split(/[\s,]+/).map(cleanHandle).filter(Boolean))];
  if (!platform || !handles.length) throw new Error("Choose a platform and enter at least one handle.");
  if (handles.length > 200) throw new Error("Max 200 handles per run.");
  await enqueue(supabase, user.id, "apify_profiles", { platform, handles, autoAnalyze: fd.get("autoAnalyze") === "on" });
  return `Queued Apify collection for ${handles.length} ${platform} profile(s). Process the queue from here or wait for the cron.`;
});

export const queueMapsSearch = action(async ({ supabase, user }, fd) => {
  if (modes().scraping !== "apify") throw new OutreachBlocked(SCRAPING_DISABLED_MESSAGE);
  const search = s(fd, "search");
  const locations = s(fd, "locations").split(/\n|;/).map((l) => l.trim()).filter(Boolean);
  const max = Math.round(Number(s(fd, "max") || 50));
  if (!search || !locations.length) throw new Error("Enter a business type and at least one location.");
  if (locations.length > 5) throw new Error("Max 5 locations per search (one Apify run each).");
  if (!(max >= 1 && max <= 500)) throw new Error("Results per location must be between 1 and 500.");
  // One run per location: the actor accepts a single location per run.
  for (const location of locations)
    await enqueue(supabase, user.id, "apify_maps", { search, location, max, contacts: fd.get("contacts") === "on", noWebsite: fd.get("noWebsite") === "on", autoAnalyze: fd.get("autoAnalyze") === "on" });
  return `Queued Google Maps search for "${search}" in ${locations.join(", ")}. Runs take a few minutes.`;
});

export const queueYoutubeSearch = action(async ({ supabase, user }, fd) => {
  if (modes().scraping !== "apify") throw new OutreachBlocked(SCRAPING_DISABLED_MESSAGE);
  const queries = s(fd, "queries").split(/\n|;/).map((q) => q.trim()).filter(Boolean);
  const maxChannels = Math.round(Number(s(fd, "maxChannels") || 25));
  if (!queries.length) throw new Error("Enter at least one search.");
  if (queries.length > 10) throw new Error("Max 10 searches per run.");
  if (!(maxChannels >= 1 && maxChannels <= 200)) throw new Error("Channels must be between 1 and 200.");
  await enqueue(supabase, user.id, "apify_youtube_search", { queries, perQuery: 20, maxChannels, autoAnalyze: fd.get("autoAnalyze") === "on" });
  return `Queued YouTube search for ${queries.length} quer${queries.length === 1 ? "y" : "ies"}; up to ${maxChannels} new channels will be collected.`;
});

export const queueApifyHashtag = action(async ({ supabase, user }, fd) => {
  if (modes().scraping !== "apify") throw new OutreachBlocked(SCRAPING_DISABLED_MESSAGE);
  const platform = parsePlatform(s(fd, "platform"));
  const hashtags = s(fd, "hashtags").split(/[\s,]+/).filter(Boolean);
  const actor = s(fd, "actor");
  if (!platform || !hashtags.length || !actor) throw new Error("Platform, hashtags and actor are required.");
  await enqueue(supabase, user.id, "apify_hashtag", {
    platform,
    hashtags,
    actor,
    limit: Number(s(fd, "limit") || 100),
    maxNew: Number(s(fd, "maxNew") || 50),
    autoAnalyze: fd.get("autoAnalyze") === "on",
  });
  return `Queued hashtag discovery for ${hashtags.join(", ")}.`;
});

export const processQueue = action(async ({ user }) => {
  // Service role, but scoped to the current user's jobs.
  const r = await runJobs(createAdminClient(), { ownerId: user.id, budgetMs: 150_000 }); // leaves headroom under maxDuration 300s
  return `Processed ${r.processed} job(s)${r.waiting ? `, ${r.waiting} waiting (Apify run or free LLM quota)` : ""}${r.failed ? `, ${r.failed} failed (will retry)` : ""}.`;
});

const jobIdsFrom = (fd: FormData) => s(fd, "jobIds").split(",").filter(Boolean);

export const retryFailedJobs = action(async ({ supabase }, fd) => {
  const ids = jobIdsFrom(fd);
  // RLS limits this to the user's own jobs. Config failures also leave "queued" jobs with an error; reset those too.
  const { data, error } = await supabase
    .from("jobs")
    .update({ status: "queued", attempts: 0, last_error: null, run_after: new Date().toISOString() })
    .in("id", ids)
    .or("status.eq.failed,last_error.not.is.null")
    .neq("status", "done")
    .select("id");
  if (error) throw error;
  return `Re-queued ${data?.length ?? 0} job(s).`;
});

export const cancelPendingJobs = action(async ({ supabase }, fd) => {
  const { data, error } = await supabase
    .from("jobs")
    .update({ status: "failed", last_error: "Cancelled by you" })
    .in("id", jobIdsFrom(fd))
    // "running" too: covers jobs left stuck by a killed run. The runner won't overwrite a cancelled job.
    .in("status", ["queued", "running"])
    .select("id");
  if (error) throw error;
  return `Cancelled ${data?.length ?? 0} pending job(s).`;
});

export const rescoreAll = action(async ({ supabase, user }) => {
  const settings = await getSettings(supabase, user.id);
  const { data } = await supabase.from("creators").select("id").eq("owner_id", user.id);
  for (const c of data ?? []) await rescoreCreator(supabase, user.id, c.id, settings);
  return `Rescored ${data?.length ?? 0} creators.`;
});

// ───────────────────────── AI ─────────────────────────

export const analyze = action(async ({ supabase, user }, fd) => {
  const r = await analyzeCreator(supabase, user.id, s(fd, "creatorId"), { fresh: fd.get("fresh") === "on" });
  return `Analysis complete${r.droppedCount ? ` — ${r.droppedCount} ungrounded claim(s) removed` : ""}.`;
});

// ───────────────────────── software opportunity ─────────────────────────

/** Fetch the creator's website/link-in-bio now and rescore. Plain page fetches: no AI quota. */
export const researchWebsite = action(async ({ supabase, user }, fd) => {
  const creatorId = s(fd, "creatorId");
  const r = await fetchCreatorWeb(supabase, user.id, creatorId, { force: fd.get("force") === "on" });
  const { opportunity: b } = await rescoreCreator(supabase, user.id, creatorId);
  if (r.note) return `${r.note} Opportunity score: ${b.total}.`;
  return `Researched ${r.fetched} page(s) (${r.ok} readable${r.skipped ? `, ${r.skipped} recent ones reused` : ""}). Opportunity score: ${b.total}.`;
});

async function queueResearch(supabase: Ctx["supabase"], userId: string, ids: string[]) {
  for (const id of ids) await enqueue(supabase, userId, "fetch_web", { creatorId: id });
  after(() => runJobs(createAdminClient(), { ownerId: userId, budgetMs: 120_000 }).then(() => undefined, (e) => console.error("research", e)));
  return `Researching ${ids.length} creator website(s) in the background — scores update as each finishes.`;
}

export const adjustOpportunity = action(async ({ supabase, user }, fd) => {
  const creatorId = s(fd, "creatorId");
  const delta = Math.round(Number(s(fd, "delta")));
  const reason = s(fd, "reason");
  if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 100) throw new Error("Enter a non-zero adjustment between -100 and 100.");
  if (!reason) throw new Error("Add a reason — adjustments are kept as an audit trail.");
  const { error } = await supabase.from("score_adjustments").insert({ owner_id: user.id, creator_id: creatorId, delta, reason });
  if (error) throw error;
  const { opportunity: b } = await rescoreCreator(supabase, user.id, creatorId);
  return `Adjusted by ${delta > 0 ? "+" : ""}${delta}. Opportunity score is now ${b.total}.`;
});

const EVIDENCE_FACTORS = new Set<string>([...OPPORTUNITY_FACTORS.map((f) => f.key), ...MANUAL_QUALITY_FACTORS]);

/** Record something you saw or were told about a lead. Confirmed/observed evidence feeds the scores; hypotheses never do. */
export const addEvidence = action(async ({ supabase, user }, fd) => {
  const creatorId = s(fd, "creatorId");
  const category = s(fd, "category");
  const factor = s(fd, "factor");
  const excerpt = s(fd, "excerpt");
  const url = s(fd, "url");
  const date = s(fd, "evidence_date");
  if (!["confirmed", "observed", "hypothesis"].includes(category)) throw new Error("Choose confirmed, observed or hypothesis.");
  if (factor && !EVIDENCE_FACTORS.has(factor)) throw new Error("Unknown score factor.");
  if (category !== "hypothesis" && !factor) throw new Error("Choose which score factor this supports, or record it as a hypothesis.");
  if (!excerpt) throw new Error("Describe what you saw or were told.");
  if (excerpt.length > 2000) throw new Error("Keep evidence under 2,000 characters.");
  if (url && !/^https?:\/\/\S+$/i.test(url)) throw new Error("The link must start with http:// or https://");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Use a YYYY-MM-DD date.");
  const { data: c } = await supabase.from("creators").select("id").eq("id", creatorId).eq("owner_id", user.id).maybeSingle();
  if (!c) throw new Error("Lead not found.");
  const { error } = await supabase.from("evidence").insert({
    owner_id: user.id,
    creator_id: creatorId,
    category,
    source: "manual",
    factor: factor || null,
    signal: s(fd, "signal") || null,
    excerpt,
    url: url || null,
    evidence_date: date || null,
    confidence: category === "confirmed" ? "high" : category === "observed" ? "medium" : "low",
    created_by: "user",
  });
  if (error) throw error;
  const { opportunity, quality } = await rescoreCreator(supabase, user.id, creatorId);
  return category === "hypothesis"
    ? "Hypothesis saved. It's shown with the scores but earns no points."
    : `Evidence saved. Opportunity ${opportunity.total}, quality ${quality.total}.`;
});

export const deleteEvidence = action(async ({ supabase, user }, fd) => {
  const creatorId = s(fd, "creatorId");
  const { error } = await supabase.from("evidence").delete().eq("id", s(fd, "id")).eq("creator_id", creatorId).eq("owner_id", user.id).eq("created_by", "user");
  if (error) throw error;
  const { opportunity, quality } = await rescoreCreator(supabase, user.id, creatorId);
  return `Evidence removed. Opportunity ${opportunity.total}, quality ${quality.total}.`;
});

export const bulkAnalyze = action(async ({ supabase, user }, fd) => {
  const ids = fd.getAll("ids").map(String).filter(Boolean);
  if (!ids.length) throw new Error("Select at least one creator.");
  if (s(fd, "do") === "research") return queueResearch(supabase, user.id, ids);
  if (modes().ai === "disabled") throw new OutreachBlocked(AI_DISABLED_MESSAGE);
  for (const id of ids) await enqueue(supabase, user.id, "analyze", { creatorId: id });
  return `Queued ${ids.length} analysis job(s).`;
});

export const generate = action(async ({ supabase, user }, fd) => {
  const proposition = (s(fd, "proposition") || "open") as "mvp" | "partnership" | "open";
  const r = await generateOutreach(supabase, user.id, s(fd, "creatorId"), {
    proposition,
    includeBudget: fd.get("includeBudget") === "on",
    extraInstructions: s(fd, "extra") || undefined,
    fresh: fd.get("fresh") === "on",
    engine: s(fd, "engine") === "ai" ? "ai" : s(fd, "engine") === "template" ? "template" : undefined,
    opportunityId: s(fd, "opportunityId") || undefined,
  });
  const what = "opportunity" in r ? `Template drafts ready (${r.opportunity})` : "AI drafts ready";
  if (modes().ai === "disabled") return r.issues.length ? `${what} — ${r.issues.length} item(s) flagged for review.` : `${what} for review.`;
  runQueueSoon(user.id);
  return `${what}. The AI is checking them now: refresh in a few seconds to see its verdict.`;
});

/** Process queued jobs (AI reviews, research…) right after responding; the daily cron picks up anything left. */
function runQueueSoon(userId: string, budgetMs = 60_000) {
  after(() => runJobs(createAdminClient(), { ownerId: userId, budgetMs }).then(() => undefined, (e) => console.error("queue", e)));
}

/** Re-run the AI check on one lead's current drafts (e.g. after editing them). */
export const reviewNow = action(async ({ supabase, user }, fd) => {
  if (modes().ai === "disabled") throw new OutreachBlocked(AI_DISABLED_MESSAGE);
  await queueReview(supabase, user.id, s(fd, "creatorId"));
  runQueueSoon(user.id);
  return "The AI is checking the drafts: refresh in a few seconds.";
});

/** AI-check every lead whose current drafts haven't been checked, or were edited since. */
export const reviewAllDrafts = action(async ({ supabase, user }) => {
  if (modes().ai === "disabled") throw new OutreachBlocked(AI_DISABLED_MESSAGE);
  const { data } = await supabase.from("messages").select("creator_id, subject, body, meta").eq("owner_id", user.id).eq("state", "draft").eq("kind", "initial").eq("channel", "email");
  const stale = new Set<string>();
  for (const m of (data ?? []) as { creator_id: string; subject: string | null; body: string; meta: { review?: { checked?: { body: string; subject: string | null } } } }[]) {
    const checked = m.meta?.review?.checked;
    if (!checked || checked.body !== m.body || (checked.subject ?? null) !== (m.subject ?? null)) stale.add(m.creator_id);
  }
  if (!stale.size) return "Every draft has already been checked by the AI.";
  for (const id of stale) await queueReview(supabase, user.id, id);
  runQueueSoon(user.id, 240_000);
  return `The AI is checking ${stale.size} lead(s) in the background: refresh in a minute.`;
});

// ───────────────────────── messages ─────────────────────────

const AUTO_SEND_DELAY_SEC = 30;

async function approveAndSend({ supabase, user }: Ctx, messageId: string, body: string, subject: string | null, undoHint: string) {
  const m = await approveMessage(supabase, user.id, messageId, body, subject);
  if (m.channel !== "email" || !m.hasEmail) return "Approved.";
  if (!integrations().resend) return "Approved. Open it from the Outreach Inbox to send it from your own email, then mark it sent.";

  // Auto-send: queue it with a short window to discard, then run the queue after responding so it goes out
  // without any page open. In production the cron also picks up anything left over.
  const admin = createAdminClient();
  await queueEmailSend(admin, user.id, messageId, m.creatorId, AUTO_SEND_DELAY_SEC);
  after(async () => {
    await new Promise((r) => setTimeout(r, (AUTO_SEND_DELAY_SEC + 2) * 1000));
    await runJobs(admin, { ownerId: user.id, budgetMs: 60_000 }).catch((e) => console.error("auto-send", e));
  });
  return `Approved — sending automatically in ${AUTO_SEND_DELAY_SEC} seconds. ${undoHint}`;
}

export const approve = action(async (ctx, fd) => {
  const body = s(fd, "body");
  if (!body) throw new Error("Message body is empty.");
  return approveAndSend(ctx, s(fd, "messageId"), body, s(fd, "subject") || null, "Discard it in Outreach Inbox to cancel.");
});

/** Refill the Overview queue after responding: pick leads, draft and AI-check, never send. */
function topUpSoon(userId: string) {
  after(async () => {
    try {
      const admin = createAdminClient();
      if (await topUpDrafts(admin, userId)) await runJobs(admin, { ownerId: userId, budgetMs: 120_000 });
    } catch (e) {
      console.error("top-up", e);
    }
  });
}

/** Overview ✓ / ✗ on one drafted email. ✓ sends exactly the text that was on screen. */
export const decide = action(async (ctx, fd) => {
  const { supabase, user } = ctx;
  const messageId = s(fd, "messageId");
  const choice = s(fd, "choice");
  if (choice !== "send" && choice !== "skip") throw new Error("Choose send or skip.");
  const { data: m } = await supabase.from("messages").select("creator_id, state, kind, subject, body").eq("id", messageId).eq("owner_id", user.id).maybeSingle();
  // Form posts turn line breaks into CRLF.
  const lf = (v: string | null) => (v ?? "").replace(/\r\n/g, "\n").trim();
  if (!m || m.state !== "draft") throw new Error("This draft was already handled or replaced. Refresh to see the current one.");

  if (choice === "send") {
    if (lf(m.body) !== lf(s(fd, "body")) || lf(m.subject) !== lf(s(fd, "subject"))) throw new Error("This draft changed since you opened the page. Refresh and check it again.");
    const message = await approveAndSend(ctx, messageId, m.body, m.subject, "Use Undo on Overview to stop it.");
    topUpSoon(user.id);
    return message;
  }

  // Skipping a first email drops the lead's whole set of drafts; skipping a follow-up also clears its reminder.
  const { error } = await supabase.from("messages").update({ state: "discarded" }).eq("owner_id", user.id).eq("creator_id", m.creator_id).eq("state", "draft");
  if (error) throw error;
  if (m.kind === "follow_up") await supabase.from("creators").update({ follow_up_at: null }).eq("id", m.creator_id).eq("owner_id", user.id);
  await supabase.from("contact_events").insert({
    owner_id: user.id,
    creator_id: m.creator_id,
    type: "note",
    message_id: messageId,
    body: m.kind === "follow_up" ? "Skipped the follow-up from Overview" : "Skipped the drafted email from Overview",
  });
  topUpSoon(user.id);
  return "Skipped. Nothing was sent.";
});

/** Take back a ✓ before the email leaves. The state check is atomic with the sender's claim, so it can't half-send. */
export const undoSend = action(async ({ supabase, user }, fd) => {
  const messageId = s(fd, "messageId");
  const { data, error } = await supabase
    .from("messages")
    .update({ state: "draft", approved_at: null })
    .eq("id", messageId)
    .eq("owner_id", user.id)
    .eq("state", "approved")
    .is("sent_at", null)
    .select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("Too late to undo: it has been sent or is being sent.");
  // Drop the queued send, so another ✓ starts a fresh 30 seconds.
  await supabase
    .from("jobs")
    .update({ status: "done", result: { skipped: "undone from Overview" } })
    .eq("owner_id", user.id)
    .eq("type", "send_email")
    .eq("payload->>messageId", messageId)
    .eq("status", "queued");
  return "Stopped. It's back in the queue.";
});

export const writeDrafts = action(async ({ supabase, user }) => {
  if (modes().ai === "disabled") throw new OutreachBlocked(AI_DISABLED_MESSAGE);
  if (!(await getSettings(supabase, user.id)).auto_draft) throw new Error("Auto-draft is off. Turn it on in Settings first.");
  const n = await topUpDrafts(createAdminClient(), user.id);
  runQueueSoon(user.id, 150_000);
  return n ? `The AI is writing for ${n} lead${n === 1 ? "" : "s"}: refresh in a minute or two.` : "No new leads to write for: every uncontacted lead with an email in your target countries has been handled. Find more in Discovery.";
});

export const saveDraft = action(async ({ supabase, user }, fd) => {
  const { data: saved } = await supabase
    .from("messages")
    .update({ body: s(fd, "body"), subject: s(fd, "subject") || null })
    .eq("id", s(fd, "messageId"))
    .eq("owner_id", user.id)
    .in("state", ["draft", "approved"])
    .select("creator_id, state, channel, kind")
    .maybeSingle();
  // An edited email or follow-up draft gets re-checked by the AI.
  if (saved?.state === "draft" && (saved.channel === "email" || saved.kind === "follow_up") && modes().ai !== "disabled") {
    await queueReview(supabase, user.id, saved.creator_id);
    runQueueSoon(user.id);
    return "Saved. The AI is re-checking it.";
  }
  return "Saved.";
});

export const discard = action(async ({ supabase, user }, fd) => {
  await supabase.from("messages").update({ state: "discarded" }).eq("id", s(fd, "messageId")).eq("owner_id", user.id).neq("state", "sent");
  return "Discarded.";
});

export const markSent = action(async ({ supabase, user }, fd) => {
  const { data: m } = await supabase.from("messages").select("body").eq("id", s(fd, "messageId")).eq("owner_id", user.id).single();
  await markSentManually(supabase, user.id, s(fd, "messageId"), s(fd, "sentBody") || m?.body || "");
  return "Marked as sent. Follow-up scheduled in 5 days.";
});

const DEMO_VIA = ["phone", "WhatsApp", "text message", "email"];

export const markDemoShared = action(async ({ supabase, user }, fd) => {
  const via = s(fd, "via");
  if (!DEMO_VIA.includes(via)) throw new Error("Choose how you contacted them.");
  await recordDemoShared(supabase, user.id, s(fd, "creatorId"), via);
  return "Saved. Follow-up set for 5 days from now.";
});

export const sendEmail = action(async ({ supabase, user }, fd) => {
  await sendApprovedEmail(supabase, user.id, s(fd, "messageId"));
  return "Email sent.";
});

// ───────────────────────── CRM ─────────────────────────

export const recordReply = action(async ({ supabase, user }, fd) => {
  const body = s(fd, "body");
  if (!body) throw new Error("Paste the reply text.");
  await logReply(supabase, user.id, s(fd, "creatorId"), {
    body,
    channel: (s(fd, "channel") || "email") as MessageChannel,
    sentiment: (s(fd, "sentiment") || "neutral") as "positive" | "neutral" | "negative",
  });
  return "Reply logged.";
});

export const updateStatus = action(async ({ supabase, user }, fd) => {
  const to = s(fd, "status") as CreatorStatus;
  if (!CREATOR_STATUSES.includes(to)) throw new Error("Invalid status");
  const id = s(fd, "creatorId");
  if (to === "do_not_contact") {
    const { data: c } = await supabase.from("creators").select("*").eq("id", id).eq("owner_id", user.id).single<Creator>();
    if (!c) throw new Error("Creator not found");
    await addToDoNotContact(supabase, user.id, c, "Marked do-not-contact from pipeline");
    return "Added to do-not-contact list.";
  }
  const { data: cur } = await supabase.from("creators").select("status").eq("id", id).eq("owner_id", user.id).single();
  if (cur?.status === "do_not_contact") throw new OutreachBlocked("Do-not-contact is permanent.");
  await setStatus(supabase, user.id, id, to, cur?.status);
  if (to === "won") {
    const { data: w } = await supabase.from("creators").select("deal_value_usd").eq("id", id).eq("owner_id", user.id).single();
    if (w?.deal_value_usd == null) return "Marked won. Add the project value on the lead page so it counts toward revenue.";
  }
  if (to === "lost") return "Marked lost. Add the reason on the lead page: it feeds the lost-reasons report.";
  return "Status updated.";
});

export const saveCrmFields = action(async ({ supabase, user }, fd) => {
  const id = s(fd, "creatorId");
  const followUp = s(fd, "follow_up_at") || null;
  const { data: before } = await supabase.from("creators").select("notes, follow_up_at").eq("id", id).eq("owner_id", user.id).single();
  const money = (k: string) => {
    const raw = s(fd, k);
    if (!raw) return null;
    const v = Number(raw.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(v) || v < 0) throw new Error("Enter amounts as positive numbers in USD.");
    return Math.round(v * 100) / 100;
  };
  const { error } = await supabase
    .from("creators")
    .update({
      notes: s(fd, "notes") || null,
      collaboration_opportunities: s(fd, "collaboration_opportunities") || null,
      follow_up_at: followUp,
      expected_value_usd: money("expected_value_usd"),
      deal_value_usd: money("deal_value_usd"),
      ...(fd.has("lost_reason") ? { lost_reason: s(fd, "lost_reason") || null } : {}),
    })
    .eq("id", id)
    .eq("owner_id", user.id);
  if (error) throw error;
  if (followUp && followUp !== before?.follow_up_at)
    await supabase.from("contact_events").insert({ owner_id: user.id, creator_id: id, type: "follow_up_set", body: `Follow-up set for ${followUp}` });
  return "Saved.";
});

// ───────────────────────── proposals & goals ─────────────────────────

const usdAmount = (raw: string) => {
  const v = Number(raw.replace(/[$,\s]/g, ""));
  if (!raw || !Number.isFinite(v) || v < 0 || v > 10_000_000) throw new Error("Enter the amount in USD, e.g. 800.");
  return Math.round(v * 100) / 100;
};

export const addProposal = action(async ({ supabase, user }, fd) => {
  const title = s(fd, "title");
  if (!title) throw new Error("Give the proposal a short title, e.g. “Online booking site”.");
  const send = fd.get("send") === "on";
  const p = await createProposal(supabase, user.id, s(fd, "creatorId"), { title, scope: s(fd, "scope") || null, amount: usdAmount(s(fd, "amount")), send });
  return send ? `Proposal “${p.title}” recorded as sent; the lead moved to Proposal sent.` : `Draft proposal “${p.title}” saved.`;
});

export const proposalAction = action(async ({ supabase, user }, fd) => {
  const id = s(fd, "proposalId");
  switch (s(fd, "op")) {
    case "sent":
      await markProposalSent(supabase, user.id, id);
      return "Marked as sent.";
    case "accept":
      await acceptProposal(supabase, user.id, id);
      return "Accepted: the lead is now Won at the proposal amount.";
    case "decline": {
      const lost = fd.get("markLost") === "on";
      await declineProposal(supabase, user.id, id, s(fd, "reason") || null, lost);
      return lost ? "Declined; the lead is marked Lost." : "Declined.";
    }
    case "withdraw":
      await withdrawProposal(supabase, user.id, id);
      return "Withdrawn.";
    default:
      throw new Error("Unknown proposal action.");
  }
});

export const saveGoals = action(async ({ supabase, user }, fd) => {
  await getSettings(supabase, user.id);
  const clients = Number(s(fd, "monthly_client_goal"));
  if (!Number.isInteger(clients) || clients < 0 || clients > 100) throw new Error("Client goal must be a whole number from 0 to 100.");
  const revenue = usdAmount(s(fd, "monthly_revenue_goal_usd"));
  const { error } = await supabase.from("settings").update({ monthly_client_goal: clients, monthly_revenue_goal_usd: revenue }).eq("owner_id", user.id);
  if (error) {
    if (/monthly_/.test(error.message)) throw new Error("Goals need migration 0009 applied first.");
    throw error;
  }
  return "Goals saved.";
});

export const addNote = action(async ({ supabase, user }, fd) => {
  const body = s(fd, "body");
  if (!body) throw new Error("Note is empty.");
  await supabase.from("contact_events").insert({ owner_id: user.id, creator_id: s(fd, "creatorId"), type: s(fd, "type") || "note", body });
  return "Added to timeline.";
});

export const markDoNotContact = action(async ({ supabase, user }, fd) => {
  const { data: c } = await supabase.from("creators").select("*").eq("id", s(fd, "creatorId")).eq("owner_id", user.id).single<Creator>();
  if (!c) throw new Error("Creator not found");
  await addToDoNotContact(supabase, user.id, c, s(fd, "reason") || "Manual");
  return `@${c.handle} added to the do-not-contact list.`;
});

export const addDncEntry = action(async ({ supabase, user }, fd) => {
  const platform = parsePlatform(s(fd, "platform"));
  const handle = s(fd, "handle") ? cleanHandle(s(fd, "handle")) : null;
  const email = s(fd, "email").toLowerCase() || null;
  if (!handle && !email) throw new Error("Enter a handle or an email.");
  if (handle && !platform) throw new Error("Choose the platform for the handle.");
  const { error } = await supabase
    .from("do_not_contact")
    .insert({ owner_id: user.id, platform: handle ? platform : null, handle, email, reason: s(fd, "reason") || "Manual" });
  if (error && error.code !== "23505") throw error;
  // Also flag any matching creator
  if (handle && platform) {
    const { data: c } = await supabase.from("creators").select("*").eq("owner_id", user.id).eq("platform", platform).eq("handle", handle).maybeSingle<Creator>();
    if (c) await addToDoNotContact(supabase, user.id, c, s(fd, "reason") || "Manual");
  }
  return "Added to do-not-contact list.";
});

// ───────────────────────── settings ─────────────────────────

export const saveSettings = action(async ({ supabase, user }, fd) => {
  await getSettings(supabase, user.id);
  const n = (k: string, d: number) => {
    const v = Number(s(fd, k));
    return Number.isFinite(v) && v > 0 ? v : d;
  };
  const values: Record<string, unknown> = {
    sender_name: s(fd, "sender_name"),
    sender_bio: s(fd, "sender_bio"),
    sender_email: s(fd, "sender_email") || null,
    target_niches: s(fd, "target_niches").split(",").map((x) => x.trim()).filter(Boolean),
    min_followers: n("min_followers", 10000),
    max_followers: n("max_followers", 100000),
    daily_email_limit: n("daily_email_limit", 20),
    llm_provider: s(fd, "llm_provider") || "anthropic",
    analysis_model: s(fd, "analysis_model") || "claude-opus-5-5",
    outreach_model: s(fd, "outreach_model") || "claude-opus-5-5",
    apify_instagram_actor: s(fd, "apify_instagram_actor") || "apify/instagram-profile-scraper",
    apify_tiktok_actor: s(fd, "apify_tiktok_actor") || "clockworks/tiktok-profile-scraper",
    apify_maps_actor: s(fd, "apify_maps_actor") || "compass/crawler-google-places",
    apify_youtube_search_actor: s(fd, "apify_youtube_search_actor") || "streamers/youtube-scraper",
    apify_youtube_channel_actor: s(fd, "apify_youtube_channel_actor") || "streamers/youtube-channel-scraper",
    apify_max_results: Math.min(500, Math.max(1, Math.round(Number(s(fd, "apify_max_results") || 100)))),
    auto_draft: fd.get("auto_draft") === "on",
    auto_draft_min_score: Math.min(100, Math.max(0, Math.round(Number(s(fd, "auto_draft_min_score")) || 55))),
    auto_draft_proposition: (["mvp", "partnership", "open"].includes(s(fd, "auto_draft_proposition")) ? s(fd, "auto_draft_proposition") : "open"),
    auto_draft_include_budget: fd.get("auto_draft_include_budget") === "on",
  };
  values.target_countries = [
    ...new Set(
      s(fd, "target_countries")
        .toUpperCase()
        .split(/[\s,]+/)
        .filter((c) => /^[A-Z]{2}$/.test(c)),
    ),
  ];
  const signature = s(fd, "email_signature");
  let { error } = await supabase.from("settings").update({ ...values, email_signature: signature }).eq("owner_id", user.id);
  // Migration 0003 not applied yet: save everything else rather than failing the whole form.
  if (error && /email_signature/.test(error.message)) {
    ({ error } = await supabase.from("settings").update(values).eq("owner_id", user.id));
    if (error) throw error;
    return "Settings saved, except the email signature: run supabase/migrations/0003_email_signature.sql in the Supabase SQL editor first.";
  }
  if (error) throw error;
  return "Settings saved. Use “Rescore all” to apply new niche/follower settings to existing creators.";
});

/** Scoring weights and opportunity thresholds. Saved as given (validated); rescoring applies them to existing leads. */
export const saveScoringConfig = action(async ({ supabase, user }, fd) => {
  await getSettings(supabase, user.id);
  if (fd.get("reset") === "on") {
    const { error } = await supabase.from("settings").update({ scoring_config: {} }).eq("owner_id", user.id);
    if (error) throw error;
    return "Scoring reset to the default weights. Use “Rescore all” in Discovery to apply.";
  }
  const int = (k: string) => {
    const v = Number(s(fd, k));
    if (!Number.isInteger(v) || v < 0 || v > 100) throw new Error(`“${k.split(".").pop()}” must be a whole number from 0 to 100.`);
    return v;
  };
  const raw = {
    quality: Object.fromEntries(QUALITY_FACTORS.map((f) => [f.key, int(`quality.${f.key}`)])),
    opportunity: Object.fromEntries(OPPORTUNITY_FACTORS.map((f) => [f.key, int(`opportunity.${f.key}`)])),
    thresholds: { high: int("thresholds.high"), promising: int("thresholds.promising"), research: int("thresholds.research") },
  };
  if (!(raw.thresholds.high >= raw.thresholds.promising && raw.thresholds.promising >= raw.thresholds.research))
    throw new Error("Thresholds must be in order: high ≥ promising ≥ needs research.");
  if (!Object.values(raw.quality).some(Boolean) || !Object.values(raw.opportunity).some(Boolean)) throw new Error("Each score needs at least one factor with a weight.");
  const config = resolveScoringConfig(raw);
  const { error } = await supabase.from("settings").update({ scoring_config: config }).eq("owner_id", user.id);
  if (error) {
    if (/scoring_config/.test(error.message)) throw new Error("Run supabase/migrations/0008_scoring_config.sql first.");
    throw error;
  }
  return "Scoring weights saved. Use “Rescore all” in Discovery to apply them to existing leads.";
});

export const snoozeFollowUp = action(async ({ supabase, user }, fd) => {
  const days = Number(s(fd, "days") || 3);
  const d = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  await supabase.from("creators").update({ follow_up_at: d }).eq("id", s(fd, "creatorId")).eq("owner_id", user.id);
  return `Follow-up moved to ${d}.`;
});

export const clearFollowUp = action(async ({ supabase, user }, fd) => {
  await supabase.from("creators").update({ follow_up_at: null }).eq("id", s(fd, "creatorId")).eq("owner_id", user.id);
  return "Follow-up cleared.";
});
