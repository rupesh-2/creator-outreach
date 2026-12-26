import { z } from "zod";
import { renderEvidence, type Evidence } from "./evidence";
import type { LintIssue } from "./outreach";

/** What the AI reviewer returns for one draft batch (the first email and its follow-up). */
export const ReviewSchema = z.object({
  verdict: z.enum(["ok", "needs_changes"]).describe("ok only if the email could be sent as written"),
  summary: z.string().describe("One sentence for the sender: why it is fine, or the main thing to fix"),
  problems: z.array(
    z.object({
      field: z.enum(["email_subject", "email_body", "follow_up"]),
      issue: z.string().describe("What is wrong and how to fix it, in plain words"),
    }),
  ),
});
export type ReviewResult = z.infer<typeof ReviewSchema>;

/** Stored on each message of the batch as meta.review. */
export interface StoredReview extends ReviewResult {
  reviewed_at: string;
  model: string;
  /** The exact text that was checked, so an edit afterwards shows as "edited since check". */
  checked: { subject: string | null; body: string; follow_up: string | null };
}

export const REVIEW_SYSTEM = `You review a cold outreach email before a human sends it. The sender is an independent software engineer writing to a small business or creator they have never spoken to.

Check the email (and its follow-up) against these rules, and report every real problem:
1. Every factual claim about the recipient (their website, business, services, posts, reviews, location) must be supported by the EVIDENCE table. Flag anything not in the evidence, or stronger than the evidence. That includes assuming a problem or a way of working the evidence does not show (e.g. that a walk-in barber takes bookings). Also flag evidence ids such as "E3" left in the text.
2. Claims about the sender (experience, past clients, results, things built) must appear in the SENDER block. Flag anything else.
3. It must read like one real person writing to another: plain words, short sentences, no hype or agency/sales phrases ("scale", "next level", "synergy", "exclusive", "quick call?"), no flattery.
4. It must make sense for this recipient: a local business is not a content creator, and the idea offered should fit what they do.
5. No money, prices or budgets unless BUDGET_ALLOWED is yes. No legal or compliance claims. No emoji.
6. Spelling, grammar, a clear subject line, a polite easy-out in the follow-up, and no leftover placeholders like [Name] or {business}.

Be strict about rules 1, 2 and 5: any breach means needs_changes. Do not flag matters of taste. If nothing needs fixing, return verdict ok with an empty problems list.`;

export function buildReviewPrompt(a: {
  recipient: string;
  evidence: Evidence[];
  senderName: string;
  senderBio: string | null | undefined;
  includeBudget: boolean;
  subject: string | null;
  body: string;
  followUp: string | null;
}): string {
  return `RECIPIENT: ${a.recipient}

EVIDENCE:
${a.evidence.length ? renderEvidence(a.evidence) : "(none)"}

SENDER: ${a.senderName}${a.senderBio ? ` — ${a.senderBio}` : ""}
BUDGET_ALLOWED: ${a.includeBudget ? "yes" : "no"}

EMAIL SUBJECT: ${a.subject ?? "(none)"}
EMAIL BODY:
${a.body}

FOLLOW-UP:
${a.followUp ?? "(none)"}`;
}

const EMAIL_FIELDS = new Set(["email_subject", "email_body", "follow_up", "observation"]);

/**
 * The final verdict: the AI's, but the rule-based lint issues always count, so a draft the AI
 * passes is still "needs changes" when a hard rule (e.g. unsupported experience claim) fired.
 */
export function combineReview(ai: ReviewResult, lint: LintIssue[] = []): ReviewResult {
  // DM and channel issues don't apply: outreach goes by email. The observation is the email's opening line.
  const lintProblems = lint
    .filter((l) => EMAIL_FIELDS.has(l.field))
    .map((l) => ({ field: (l.field === "observation" ? "email_body" : l.field) as ReviewResult["problems"][number]["field"], issue: l.issue }));
  const problems = [...ai.problems, ...lintProblems.filter((l) => !ai.problems.some((p) => p.issue === l.issue))];
  if (!problems.length) return { ...ai, verdict: "ok", problems: [] };
  return { verdict: "needs_changes", summary: ai.verdict === "ok" ? `${problems.length} issue(s) found by the automatic checks.` : ai.summary, problems };
}

/** Where a draft stands with the AI reviewer, for tags and banners. */
export type ReviewState = "ok" | "needs_changes" | "edited" | "pending";

export function reviewState(review: StoredReview | undefined, current: { subject: string | null; body: string; followUp: string | null }): ReviewState {
  if (!review) return "pending";
  const same = review.checked.body === current.body && (review.checked.subject ?? null) === (current.subject ?? null) && (review.checked.follow_up ?? null) === (current.followUp ?? null);
  if (!same) return "edited";
  return review.verdict;
}
