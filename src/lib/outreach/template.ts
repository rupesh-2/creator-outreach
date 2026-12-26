/**
 * Template outreach: first-contact drafts built from a rule-based opportunity, with no AI. Every factual line comes
 * from the opportunity's evidence (its opening sentence); everything else is the sender introducing themselves and
 * asking a question. Drafts are always reviewed and edited by you before anything is sent.
 */
import { senderBioFor } from "@/lib/outreach/clean";
import { availableChannels, fallbackChannel, lintOutreach, BUDGET_RANGE, type LintIssue, type OutreachResult } from "@/lib/ai/outreach";
import type { Evidence } from "@/lib/ai/evidence";
import type { OpportunityIdea } from "@/lib/opportunities/rules";
import type { Creator, Settings } from "@/lib/types";

export type Proposition = "mvp" | "partnership" | "open";

/** A first name we can greet by, or null: handles, brand names with emoji, or "Coach Jess 💪 | Macros" aren't names. */
function greetingName(c: Pick<Creator, "platform" | "display_name">): string | null {
  const name = c.display_name?.trim();
  if (!name) return null;
  if (c.platform === "google_maps") return name.length <= 60 ? `${name} team` : null;
  const first = name.split(/\s+/)[0];
  return /^\p{Lu}[\p{L}'-]{1,19}$/u.test(first) ? first : null;
}

/** Your Settings bio's first sentence, only when it reads as first person ("I build …") and doesn't repeat the intro. */
function bioLine(bio: string | null | undefined): string {
  const first = (bio?.trim().match(/^[^.!?\n]{1,200}[.!?]?/)?.[0] ?? "").trim();
  if (!/^I\s(?!'?m\b|am\b)/.test(first) || /software engineer/i.test(first)) return "";
  return /[.!?]$/.test(first) ? first : `${first}.`;
}

export function buildTemplateOutreach(args: {
  creator: Creator;
  opportunity: OpportunityIdea;
  settings: Pick<Settings, "sender_name" | "sender_bio">;
  proposition: Proposition;
  includeBudget: boolean;
}): { result: OutreachResult; evidence: Evidence[]; issues: LintIssue[] } {
  const { creator: c, opportunity: o, settings: s } = args;
  const channels = availableChannels(c);
  if (!channels.length) throw new Error("No way to contact this lead yet: add a business email (or the profile that has messaging) first.");

  const name = greetingName(c);
  const hi = name ? `Hi ${name}` : "Hi there";
  const sender = s.sender_name?.trim() || "[your name]";
  const bio = bioLine(senderBioFor(s.sender_bio, c.platform));
  const opening = o.opening || `I came across ${c.platform === "google_maps" && c.display_name ? c.display_name : "your work"} and had an idea that might help.`;
  const budget = args.includeBudget ? ` A first version would typically be around ${BUDGET_RANGE}, depending on what you need.` : "";
  const ask = {
    open: "If something like that would help, I'd be glad to hear how things work on your side and whether it's worth building.",
    mvp: `I could build a first version for you and adjust it with your feedback.${budget}`,
    partnership: "I'd also be open to building it together as a partnership: I'd bring the engineering, you'd bring the know-how of your business.",
  }[args.proposition];
  // A website is easy to show: offer a sample instead of asking for a conversation.
  const sample = c.platform === "google_maps" && o.id === "website_refresh";
  const shortAsk = { open: "Would that be useful?", mvp: "Would a first version be useful?", partnership: "Open to exploring it together?" }[args.proposition];

  const email_body = [
    `${hi},`,
    opening,
    `I'm ${sender}, a software engineer.${bio ? ` ${bio}` : ""} One idea: ${o.idea}.`,
    ...(sample
      ? [`I can make a free sample of your new homepage so you can see it before deciding anything.${budget}`, "Want me to send one over? If not, no worries at all."]
      : [ask, "Would that be worth a short chat? If not, no worries at all."]),
    sender,
  ].join("\n\n");
  const dm = `${hi}! ${opening} I'm ${sender}, a software engineer. One idea: ${o.idea}. ${shortAsk} No worries if not.`;
  const follow_up = `${hi}, just following up on my note about ${o.short}. Happy to sketch how it could work for you, and no worries if it's not a priority right now.`;
  const subjectName = c.platform === "google_maps" ? c.display_name?.trim() : name;
  const recommended = fallbackChannel(channels);

  const evidence: Evidence[] = o.evidence.map((e, i) => ({ id: `O${i + 1}`, kind: "profile", text: `${e.signal}: ${e.excerpt}`, ...(e.url ? { url: e.url } : {}) }));
  const result: OutreachResult = {
    observation: { text: opening, evidence: o.opening ? evidence.map((e) => e.id) : [] },
    why_good_candidate: { text: `${o.title}: ${o.problem}`, evidence: evidence.map((e) => e.id) },
    instagram_dm: dm,
    tiktok_dm: dm,
    email_subject: o.id === "build_their_app" || o.id === "digital_products" || o.id === "from_your_notes" ? cap(o.short) : subjectName ? `${cap(o.short)} for ${subjectName}?` : `${cap(o.short)}?`,
    email_body,
    follow_up,
    recommended_channel: recommended === "email" || recommended === "instagram_dm" || recommended === "tiktok_dm" ? recommended : "email",
    channel_reason: recommended === "email" ? "They list a public business email." : `No public email; ${recommended.replace(/_/g, " ")} matches their platform.`,
  };
  const issues = lintOutreach(result, { includeBudget: args.includeBudget, evidence, channels: ["email", "instagram_dm", "tiktok_dm"], senderBio: s.sender_bio, platform: c.platform });
  if (!o.opening) issues.unshift({ field: "observation", issue: "Generic opening: replace it with what you actually saw or were told." });
  if (!s.sender_name?.trim()) issues.unshift({ field: "email_body", issue: "Your first name isn't set in Settings: replace [your name]." });
  return { result, evidence, issues: dedupe(issues) };
}

const cap = (x: string) => x[0].toUpperCase() + x.slice(1);

function dedupe(issues: LintIssue[]) {
  const seen = new Set<string>();
  return issues.filter((i) => !seen.has(i.field + i.issue) && seen.add(i.field + i.issue));
}
