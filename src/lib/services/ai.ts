import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ANALYSIS_SYSTEM, AnalysisSchema, buildAnalysisPrompt, groundAnalysis, type AnalysisResult } from "@/lib/ai/analysis";
import { buildEvidence, type Evidence } from "@/lib/ai/evidence";
import { OutreachSchema, availableChannels, buildOutreachPrompt, fallbackChannel, lintOutreach, outreachSystem } from "@/lib/ai/outreach";
import { REVIEW_SYSTEM, ReviewSchema, buildReviewPrompt, combineReview, type StoredReview } from "@/lib/ai/review";
import { generateJson } from "@/lib/llm";
import { modes } from "@/lib/modes";
import { unescapeNewlines } from "@/lib/text";
import { cleanDraft, senderBioFor } from "@/lib/outreach/clean";
import { revisionNotes, shouldRevise } from "@/lib/outreach/queue";
import { detectOpportunities } from "@/lib/opportunities/rules";
import { buildTemplateOutreach } from "@/lib/outreach/template";
import type { Creator, CreatorPost, Message, MessageChannel } from "@/lib/types";
import { advanceStatus, rescoreCreator } from "./creators";
import { getSettings } from "./settings";

async function loadCreator(db: SupabaseClient, ownerId: string, creatorId: string) {
  const { data: creator } = await db.from("creators").select("*").eq("id", creatorId).eq("owner_id", ownerId).single<Creator>();
  if (!creator) throw new Error("Creator not found");
  const { data: posts } = await db
    .from("creator_posts")
    .select("*")
    .eq("creator_id", creatorId)
    .order("posted_at", { ascending: false, nullsFirst: false })
    .limit(15);
  return { creator, posts: (posts ?? []) as CreatorPost[] };
}

/** Never draft for someone who opted out or declined. */
function assertDraftable(c: Creator) {
  if (c.status === "do_not_contact" || c.status === "lost") throw new Error(`This lead is marked “${c.status.replace(/_/g, " ")}”: no drafts.`);
}

/** Settings model fields apply to Anthropic/OpenAI only; free providers pick their own model per endpoint. */
const modelFor = (provider: string, model: string) => (provider === "anthropic" || provider === "openai" ? model : "auto");

export async function analyzeCreator(db: SupabaseClient, ownerId: string, creatorId: string, opts: { fresh?: boolean } = {}) {
  const settings = await getSettings(db, ownerId);
  const { creator, posts } = await loadCreator(db, ownerId, creatorId);
  const evidence = buildEvidence(creator, posts);

  const { data, model } = await generateJson({
    db,
    ownerId,
    task: "analysis",
    provider: settings.llm_provider,
    model: modelFor(settings.llm_provider, settings.analysis_model),
    system: ANALYSIS_SYSTEM,
    prompt: buildAnalysisPrompt(creator, evidence, settings.target_niches),
    schema: AnalysisSchema,
    schemaName: "creator_analysis",
    maxTokens: 8000,
    effort: "medium",
    useCache: !opts.fresh,
  });
  const { result, dropped } = groundAnalysis(data, evidence);

  const { data: saved, error } = await db
    .from("analyses")
    .insert({ owner_id: ownerId, creator_id: creatorId, result, evidence, dropped_claims: dropped, provider: settings.llm_provider, model })
    .select("id")
    .single();
  if (error) throw error;

  if (result.collaboration_opportunities.length && !creator.collaboration_opportunities)
    await db
      .from("creators")
      .update({ collaboration_opportunities: result.collaboration_opportunities.map((o) => `• ${o.opportunity}`).join("\n") })
      .eq("id", creatorId);

  await advanceStatus(db, ownerId, creatorId, "research_pending");
  await rescoreCreator(db, ownerId, creatorId, settings); // niche from analysis feeds niche relevance; may promote to qualified
  return { analysisId: saved.id as string, droppedCount: dropped.length };
}

export interface OutreachOptions {
  proposition: "mvp" | "partnership" | "open";
  includeBudget: boolean;
  extraInstructions?: string;
  fresh?: boolean;
  /** template = rule-based, free, no AI (the default when AI is off). ai = grounded in the latest AI analysis. */
  engine?: "template" | "ai";
  /** Which rule-based opportunity to lead with (template engine); defaults to the strongest. */
  opportunityId?: string;
  /** Drafted by the automatic pipeline rather than by a click. */
  auto?: boolean;
  /** Already rewritten once after a failed AI check, so it isn't rewritten again. */
  revised?: boolean;
}

/** Free drafts from the strongest (or chosen) rule-based opportunity. No AI, no analysis needed. */
export async function generateTemplateOutreach(db: SupabaseClient, ownerId: string, creatorId: string, opts: OutreachOptions) {
  const settings = await getSettings(db, ownerId);
  const { creator } = await loadCreator(db, ownerId, creatorId);
  assertDraftable(creator);
  const ideas = detectOpportunities(creator.opportunity_breakdown);
  if (!ideas.length)
    throw new Error("No software opportunity in the evidence yet: research their website, or record what you know under “Your evidence”, then try again.");
  const opportunity = ideas.find((o) => o.id === opts.opportunityId) ?? ideas[0];
  const { result: out, evidence, issues } = buildTemplateOutreach({ creator, opportunity, settings, proposition: opts.proposition, includeBudget: opts.includeBudget });
  const channels = availableChannels(creator);
  const recommended = fallbackChannel(channels);
  const dm = channels.find((ch) => ch !== "email");
  const batch = randomUUID();
  const meta = {
    engine: "template",
    opportunity: { id: opportunity.id, title: opportunity.title, strength: opportunity.strength },
    observation: out.observation,
    why_good_candidate: out.why_good_candidate,
    evidence,
    channel_reason: out.channel_reason,
    issues,
    options: opts,
  };
  await db.from("messages").update({ state: "discarded" }).eq("creator_id", creatorId).eq("owner_id", ownerId).eq("state", "draft");
  const base = { owner_id: ownerId, creator_id: creatorId, analysis_id: null, batch_id: batch, state: "draft", meta, rationale: out.why_good_candidate.text };
  const rows = [
    ...(channels.includes("email")
      ? [{ ...base, channel: "email", kind: "initial", subject: out.email_subject, body: out.email_body, generated_body: out.email_body, recommended: recommended === "email" }]
      : []),
    ...(dm ? [{ ...base, channel: dm, kind: "initial", body: out.instagram_dm, generated_body: out.instagram_dm, recommended: recommended === dm }] : []),
    { ...base, channel: recommended, kind: "follow_up", body: out.follow_up, generated_body: out.follow_up, recommended: false },
  ];
  const { error } = await db.from("messages").insert(rows);
  if (error) throw error;
  await advanceStatus(db, ownerId, creatorId, "ready_for_review");
  await queueReview(db, ownerId, creatorId, batch);
  return { batchId: batch, issues, opportunity: opportunity.title };
}

export async function generateOutreach(db: SupabaseClient, ownerId: string, creatorId: string, opts: OutreachOptions) {
  if (opts.engine === "template" || (!opts.engine && modes().ai === "disabled")) return generateTemplateOutreach(db, ownerId, creatorId, opts);
  const settings = await getSettings(db, ownerId);
  const { creator } = await loadCreator(db, ownerId, creatorId);
  assertDraftable(creator);

  const { data: analysis } = await db
    .from("analyses")
    .select("id, result, evidence")
    .eq("creator_id", creatorId)
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!analysis) throw new Error("Run the AI analysis first (AI drafts are grounded in it), or use the free template drafts.");
  const evidence = analysis.evidence as Evidence[];
  const channels = availableChannels(creator);
  if (!channels.length) throw new Error("No way to contact this lead yet: add a business email (or the profile that has messaging) first.");

  const { data: raw } = await generateJson({
    db,
    ownerId,
    task: "outreach",
    provider: settings.llm_provider,
    model: modelFor(settings.llm_provider, settings.outreach_model),
    system: outreachSystem(creator.platform),
    prompt: buildOutreachPrompt({ creator, evidence, analysis: analysis.result as AnalysisResult, settings, ...opts }),
    schema: OutreachSchema,
    schemaName: "creator_outreach",
    maxTokens: 6000,
    effort: "medium",
    useCache: !opts.fresh,
  });

  const out = { ...raw };
  for (const k of ["instagram_dm", "tiktok_dm", "email_body", "follow_up"] as const) out[k] = cleanDraft(unescapeNewlines(out[k]), creator.platform);
  out.email_subject = cleanDraft(out.email_subject, creator.platform);

  const issues = lintOutreach(out, { includeBudget: opts.includeBudget, evidence, channels, senderBio: settings.sender_bio, platform: creator.platform });
  const recommended: MessageChannel = channels.includes(out.recommended_channel) ? out.recommended_channel : fallbackChannel(channels);
  const channelReason = channels.includes(out.recommended_channel)
    ? out.channel_reason
    : `${recommended} chosen automatically (model suggested an unavailable channel).`;
  const batch = randomUUID();
  const meta = { engine: "ai", observation: out.observation, why_good_candidate: out.why_good_candidate, channel_reason: channelReason, issues, options: opts };

  // Discard older unsent drafts so the review queue shows only the latest batch.
  await db.from("messages").update({ state: "discarded" }).eq("creator_id", creatorId).eq("owner_id", ownerId).eq("state", "draft");

  const base = { owner_id: ownerId, creator_id: creatorId, analysis_id: analysis.id, batch_id: batch, state: "draft", meta, rationale: out.why_good_candidate.text };
  const rows = [
    { ...base, channel: "instagram_dm", kind: "initial", body: out.instagram_dm, generated_body: out.instagram_dm, recommended: recommended === "instagram_dm" },
    { ...base, channel: "tiktok_dm", kind: "initial", body: out.tiktok_dm, generated_body: out.tiktok_dm, recommended: recommended === "tiktok_dm" },
    { ...base, channel: "email", kind: "initial", subject: out.email_subject, body: out.email_body, generated_body: out.email_body, recommended: recommended === "email" },
    { ...base, channel: recommended, kind: "follow_up", body: out.follow_up, generated_body: out.follow_up, recommended: false },
  ];
  const { error } = await db.from("messages").insert(rows);
  if (error) throw error;
  await advanceStatus(db, ownerId, creatorId, "ready_for_review");
  await queueReview(db, ownerId, creatorId, batch);
  return { batchId: batch, issues };
}

/** Queue the AI review of a new draft batch (a job, so a busy free provider never blocks drafting). */
export async function queueReview(db: SupabaseClient, ownerId: string, creatorId: string, batchId?: string) {
  if (modes().ai === "disabled") return false;
  const { error } = await db.from("jobs").insert({ owner_id: ownerId, type: "review", payload: { creatorId, ...(batchId ? { batchId } : {}) } });
  if (error) throw error;
  return true;
}

/**
 * AI review of the latest draft batch: checks the first email and its follow-up against the evidence and the
 * outreach rules, re-runs the rule-based lint on the current text, and stores the verdict as meta.review on
 * every message of the batch. Never approves or sends anything.
 */
export async function reviewDrafts(db: SupabaseClient, ownerId: string, creatorId: string) {
  const settings = await getSettings(db, ownerId);
  const { creator } = await loadCreator(db, ownerId, creatorId);
  const { data: rows } = await db
    .from("messages")
    .select("*")
    .eq("creator_id", creatorId)
    .eq("owner_id", ownerId)
    .eq("state", "draft")
    .order("created_at", { ascending: false });
  const drafts = (rows ?? []) as (Message & { meta?: Record<string, unknown> })[];
  const batchId = drafts[0]?.batch_id;
  const batch = drafts.filter((m) => m.batch_id === batchId);
  const email = batch.find((m) => m.kind === "initial" && m.channel === "email");
  if (!email) return { skipped: "no email draft to review" };
  const followUp = batch.find((m) => m.kind === "follow_up") ?? null;
  const meta = (email.meta ?? {}) as { evidence?: Evidence[]; observation?: OutreachResultLite["observation"]; options?: { includeBudget?: boolean } };

  let evidence = meta.evidence ?? [];
  if (!evidence.length) {
    const { data: analysis } = await db.from("analyses").select("evidence").eq("creator_id", creatorId).eq("owner_id", ownerId).order("created_at", { ascending: false }).limit(1).maybeSingle();
    evidence = (analysis?.evidence ?? []) as Evidence[];
  }
  const includeBudget = !!meta.options?.includeBudget;
  const recipient =
    creator.platform === "google_maps"
      ? `local business "${creator.display_name ?? creator.handle}"${creator.niche ? `, ${creator.niche}` : ""}${creator.address ? `, ${creator.address}` : ""}`
      : `${creator.platform} creator @${creator.handle}${creator.display_name ? ` (${creator.display_name})` : ""}`;

  const { data, model } = await generateJson({
    db,
    ownerId,
    task: "review",
    provider: settings.llm_provider,
    model: modelFor(settings.llm_provider, settings.outreach_model),
    system: REVIEW_SYSTEM,
    prompt: buildReviewPrompt({
      recipient,
      evidence,
      senderName: settings.sender_name,
      senderBio: senderBioFor(settings.sender_bio, creator.platform),
      includeBudget,
      subject: email.subject,
      body: email.body,
      followUp: followUp?.body ?? null,
    }),
    schema: ReviewSchema,
    schemaName: "outreach_review",
    maxTokens: 2000,
    effort: "low",
  });

  const lint = lintOutreach(
    {
      observation: meta.observation ?? { text: "", evidence: evidence.slice(0, 1).map((e) => e.id) },
      why_good_candidate: { text: "", evidence: [] },
      instagram_dm: "",
      tiktok_dm: "",
      email_subject: email.subject ?? "",
      email_body: email.body,
      follow_up: followUp?.body ?? "",
      recommended_channel: "email",
      channel_reason: "",
    },
    { includeBudget, evidence, channels: ["email"], senderBio: settings.sender_bio, platform: creator.platform },
  );
  const review: StoredReview = {
    ...combineReview(data, lint),
    reviewed_at: new Date().toISOString(),
    model,
    checked: { subject: email.subject, body: email.body, follow_up: followUp?.body ?? null },
  };
  for (const m of batch)
    await db.from("messages").update({ meta: { ...(m.meta ?? {}), review } }).eq("id", m.id).eq("owner_id", ownerId).eq("state", "draft");
  // For the job runner: options for one rewrite of a flagged automatic draft.
  const options = (email.meta as { options?: OutreachOptions } | undefined)?.options;
  const revise =
    batchId && options && shouldRevise(email.meta, review.verdict, batch)
      ? { batchId, options: { ...options, revised: true, fresh: true, extraInstructions: revisionNotes(review.problems) } }
      : null;
  return { verdict: review.verdict, problems: review.problems.length, revise };
}

type OutreachResultLite = { observation: { text: string; evidence: string[] } };
