import { reviewState, type ReviewState, type StoredReview } from "@/lib/ai/review";
import { PRE_CONTACT_STATUSES, type Creator, type MessageChannel, type MessageKind } from "@/lib/types";

/** How many decisions to keep waiting on Overview; automatic drafting tops the queue up to this. */
export const QUEUE_TARGET = 10;

export type QueueLead = Pick<Creator, "handle" | "display_name" | "platform" | "business_email" | "status" | "score" | "country" | "niche" | "address" | "follow_up_at" | "last_contacted_at">;

export interface QueueRow {
  id: string;
  creator_id: string;
  batch_id: string | null;
  channel: MessageChannel;
  kind: MessageKind;
  subject: string | null;
  body: string;
  created_at: string;
  meta: {
    opportunity?: { title: string };
    observation?: { text: string };
    why_good_candidate?: { text: string };
    review?: StoredReview;
  } | null;
  creators: QueueLead;
}

export interface QueueItem {
  id: string;
  creatorId: string;
  kind: "initial" | "follow_up";
  lead: string;
  about: string;
  to: string;
  subject: string | null;
  body: string;
  why: string | null;
  noticed: string | null;
  idea: string | null;
  firstSentAt: string | null;
  score: number | null;
  country: string | null;
  review: ReviewState;
  reviewSummary: string | null;
  problems: string[];
}

export const leadName = (c: Pick<Creator, "platform" | "display_name" | "handle">) => (c.platform === "google_maps" ? (c.display_name ?? c.handle) : `@${c.handle}`);

const RANK: Record<ReviewState, number> = { ok: 0, edited: 1, pending: 2, needs_changes: 3 };

/**
 * The emails waiting for a ✓ or ✗: each lead's latest first email, plus follow-ups that are due and unanswered.
 * `rewriting` = leads whose draft the AI is replacing right now; they come back once the new draft is ready.
 */
export function buildSendQueue(rows: QueueRow[], today: string, rewriting: Set<string> = new Set()): QueueItem[] {
  const newestFirst = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const seen = new Set<string>();
  const items: { item: QueueItem; score: number }[] = [];
  for (const m of newestFirst) {
    const c = m.creators;
    if (m.channel !== "email" || !c.business_email || seen.has(m.creator_id) || rewriting.has(m.creator_id)) continue;
    const first = m.kind === "initial" && PRE_CONTACT_STATUSES.includes(c.status);
    const followUp = m.kind === "follow_up" && c.status === "contacted" && !!c.follow_up_at && c.follow_up_at <= today;
    if (!first && !followUp) continue;
    seen.add(m.creator_id);

    const review = m.meta?.review;
    const pairedFollowUp = rows.find((r) => r.creator_id === m.creator_id && r.batch_id === m.batch_id && r.kind === "follow_up");
    const state = first
      ? reviewState(review, { subject: m.subject, body: m.body, followUp: pairedFollowUp?.body ?? null })
      : !review
        ? "pending"
        : review.checked.follow_up !== m.body
          ? "edited"
          : review.problems.some((p) => p.field === "follow_up")
            ? "needs_changes"
            : "ok";
    const current = state === "ok" || state === "needs_changes";
    const item: QueueItem = {
      id: m.id,
      creatorId: m.creator_id,
      kind: first ? "initial" : "follow_up",
      lead: leadName(c),
      about: [c.niche, c.address].filter(Boolean).join(" · "),
      to: c.business_email,
      subject: m.subject,
      body: m.body,
      why: m.meta?.why_good_candidate?.text || null,
      noticed: m.meta?.observation?.text || null,
      idea: m.meta?.opportunity?.title ?? null,
      firstSentAt: first ? null : c.last_contacted_at,
      score: c.score,
      country: c.country,
      review: state,
      reviewSummary: first && current ? (review?.summary ?? null) : null,
      problems: state === "needs_changes" ? (review?.problems ?? []).filter((p) => first || p.field === "follow_up").map((p) => p.issue) : [],
    };
    items.push({ item, score: c.score ?? -1 });
  }
  // Due follow-ups first, then drafts the AI passed, best leads first.
  return items
    .sort((a, b) => Number(b.item.kind === "follow_up") - Number(a.item.kind === "follow_up") || RANK[a.item.review] - RANK[b.item.review] || b.score - a.score)
    .map((x) => x.item);
}

/**
 * Order in which automatic drafting picks leads: good matches (score and target country) first, then the rest by
 * score. Leads known to be outside the target countries are left out; an unknown country is allowed but comes later.
 */
export function pickLeads<T extends { score: number | null; country: string | null }>(leads: T[], minScore: number, targets: string[]): T[] {
  const inRegion = (l: T) => !targets.length || (!!l.country && targets.includes(l.country));
  const good = (l: T) => inRegion(l) && (l.score ?? 0) >= minScore;
  return leads
    .filter((l) => inRegion(l) || !l.country)
    .sort((a, b) => Number(good(b)) - Number(good(a)) || (b.score ?? 0) - (a.score ?? 0));
}

/** What an automatic draft remembers about how it was made (messages.meta). */
interface DraftMeta {
  engine?: string;
  options?: { auto?: boolean; revised?: boolean };
}

/**
 * Whether the AI should rewrite a draft its own check flagged: only drafts it wrote unprompted, only once,
 * and never one you have edited.
 */
export function shouldRevise(meta: DraftMeta | null | undefined, verdict: string, messages: { body: string; generated_body: string | null }[]): boolean {
  return verdict === "needs_changes" && meta?.engine === "ai" && !!meta.options?.auto && !meta.options.revised && messages.every((m) => m.body === m.generated_body);
}

export function revisionNotes(problems: { field: string; issue: string }[]): string {
  return `A reviewer rejected the previous draft. Write a new one that avoids these problems:\n${problems.map((p) => `- ${p.field}: ${p.issue}`).join("\n")}`;
}
