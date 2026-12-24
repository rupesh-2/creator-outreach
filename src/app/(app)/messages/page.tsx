import { AlertTriangle, Star } from "lucide-react";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { OpportunityBadge, PriorityBadge, StatusBadge } from "@/components/badges";
import { MessageEditor } from "@/components/message-editor";
import { NativeSelect } from "@/components/native-select";
import { Empty, PageHeader } from "@/components/page-header";
import { SubmitButton } from "@/components/submit-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { AnalysisResult } from "@/lib/ai/analysis";
import type { Evidence } from "@/lib/ai/evidence";
import { BUDGET_RANGE, type LintIssue } from "@/lib/ai/outreach";
import { reviewState, type ReviewState, type StoredReview } from "@/lib/ai/review";
import { modes } from "@/lib/modes";
import { detectOpportunities } from "@/lib/opportunities/rules";
import { compact, date, dateTime } from "@/lib/format";
import { requireUser } from "@/lib/supabase/server";
import { ACTIVE_STATUSES, PRE_CONTACT_STATUSES, type Creator, type Message } from "@/lib/types";
import { approve, bulkAnalyze, discard, generate, reviewAllDrafts, reviewNow, saveDraft } from "../actions";

const LIMITS: Record<string, number> = { instagram_dm: 450, tiktok_dm: 450, linkedin_message: 450, x_dm: 450, follow_up: 300 };
const TITLES: Record<string, string> = {
  "initial:instagram_dm": "Instagram DM",
  "initial:tiktok_dm": "TikTok message",
  "initial:email": "Email",
  "follow_up:email": "Follow-up (email)",
  "follow_up:instagram_dm": "Follow-up (Instagram DM)",
  "follow_up:tiktok_dm": "Follow-up (TikTok DM)",
  "initial:linkedin_message": "LinkedIn message",
  "initial:x_dm": "X message",
  "follow_up:linkedin_message": "Follow-up (LinkedIn)",
  "follow_up:x_dm": "Follow-up (X)",
};

interface Meta {
  engine?: "ai" | "template";
  opportunity?: { id: string; title: string; strength: string };
  evidence?: Evidence[];
  observation?: { text: string; evidence: string[] };
  why_good_candidate?: { text: string; evidence: string[] };
  channel_reason?: string;
  issues?: LintIssue[];
  review?: StoredReview;
}

export default async function MessagesPage({ searchParams }: PageProps<"/messages">) {
  const { creator: creatorId, view } = (await searchParams) as { creator?: string; view?: string };
  const { supabase } = await requireUser();

  if (!creatorId) {
    const contacted = view === "contacted";
    const TODO_STATUSES = PRE_CONTACT_STATUSES.filter((st) => st !== "discovered");
    const CONTACTED_OR = `last_contacted_at.not.is.null,status.in.(${[...ACTIVE_STATUSES, "won", "lost"].join(",")})`;
    const todo = (cols: string, head = false) =>
      supabase.from("creators").select(cols, { count: "exact", head }).in("status", TODO_STATUSES).is("last_contacted_at", null).not("business_email", "is", null);
    // No email yet, but a real software opportunity: worth finding a way to reach them. Includes leads not yet researched.
    const research = (cols: string, head = false) =>
      supabase
        .from("creators")
        .select(cols, { count: "exact", head })
        .in("status", PRE_CONTACT_STATUSES)
        .is("last_contacted_at", null)
        .is("business_email", null)
        .gte("opportunity_score", 50);
    const done = (cols: string, head = false) => supabase.from("creators").select(cols, { count: "exact", head }).or(CONTACTED_OR);
    const [{ data }, { data: researchData }, { count: todoCount }, { count: researchCount }, { count: doneCount }] = await Promise.all([
      contacted
        ? done("*").order("last_contacted_at", { ascending: false, nullsFirst: false }).limit(100)
        : todo("*").order("score", { ascending: false, nullsFirst: false }).limit(100),
      contacted ? Promise.resolve({ data: [] }) : research("*").order("opportunity_score", { ascending: false }).limit(50),
      todo("id", true),
      research("id", true),
      done("id", true),
    ]);
    const list = (data ?? []) as unknown as Creator[];
    const toResearch = (researchData ?? []) as unknown as Creator[];
    const { data: msgRows } = list.length
      ? await supabase
          .from("messages")
          .select("creator_id, state, kind, channel, subject, body, sent_at, review:meta->review")
          .in("creator_id", list.map((c) => c.id))
          .in("state", ["draft", "approved", "sent"])
      : { data: [] };
    const outreach = outreachByLead((msgRows ?? []) as unknown as MsgRow[]);
    const RANK: Record<string, number> = { ok: 0, edited: 1, pending: 2, needs_changes: 3, approved: 4, none: 5, sent: 6 };
    const rank = (o?: Outreach) => RANK[o ? (o.state === "draft" ? o.review : o.state) : "none"];
    if (!contacted) list.sort((a, b) => rank(outreach.get(a.id)) - rank(outreach.get(b.id)));
    const aiOn = modes().ai !== "disabled";
    const unchecked = list.filter((c) => ["pending", "edited"].includes(outreach.get(c.id)?.review ?? "")).length;

    return (
      <>
        <PageHeader title="Message Generator" description="Pick a lead to draft and review personalised outreach. The AI checks every draft; you decide what gets sent.">
          {aiOn && !contacted && unchecked > 0 && (
            <ActionForm action={reviewAllDrafts}>
              <SubmitButton size="sm" variant="outline" pendingText="Queuing…">
                AI-check {unchecked} unchecked draft{unchecked === 1 ? "" : "s"}
              </SubmitButton>
            </ActionForm>
          )}
        </PageHeader>
        <div className="mb-4 inline-flex rounded-lg border bg-muted/40 p-1 text-sm">
          {[
            { href: "/messages", label: "To contact", count: todoCount ?? 0, on: !contacted },
            { href: "/messages?view=contacted", label: "Contacted", count: doneCount ?? 0, on: contacted },
          ].map((t) => (
            <Link
              key={t.href}
              href={t.href}
              className={`flex items-center gap-2 rounded-md px-3 py-1.5 transition-colors ${t.on ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            >
              {t.label}
              <span className="rounded-full bg-muted-foreground/15 px-1.5 text-[11px] tabular-nums">{t.count}</span>
            </Link>
          ))}
        </div>

        {!contacted && <h2 className="mb-2 text-sm font-semibold">Ready to contact · has an email ({todoCount ?? 0})</h2>}
        {list.length ? (
          <div className="overflow-hidden rounded-xl border">
            <ul className="divide-y">
              {list.map((c) => (
                <li key={c.id}>
                  <Link href={`/messages?creator=${c.id}`} className="flex items-center gap-3 p-3 hover:bg-muted/40">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{leadName(c)}</div>
                      <div className="text-xs text-muted-foreground">
                        {c.platform === "google_maps" ? "Google Maps" : `${c.platform} · ${compact(c.followers)} followers`} {c.business_email ? `· ${c.business_email}` : ""}
                        {detectOpportunities(c.opportunity_breakdown)[0] && <> · idea: {detectOpportunities(c.opportunity_breakdown)[0].title}</>}
                      </div>
                      {outreach.get(c.id)?.summary && <div className="mt-0.5 text-xs text-muted-foreground italic">AI: {outreach.get(c.id)!.summary}</div>}
                    </div>
                    <OutreachTag o={outreach.get(c.id)} lastContactedAt={c.last_contacted_at} />
                    <StatusBadge status={c.status} />
                    <PriorityBadge priority={c.priority} score={c.score} />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <Empty>{contacted ? "You haven't contacted anyone yet. Leads move here once a message is marked sent." : "No leads with an email left to contact."}</Empty>
        )}

        {!contacted && (
          <section className="mt-8">
            <h2 className="text-sm font-semibold">Needs contact info · worth researching ({researchCount ?? 0})</h2>
            <p className="mb-2 text-xs text-muted-foreground">
              No email found yet, but a software opportunity of 50 or more. Research their website to look for an email, or call them. Leads that get an email move up to &ldquo;Ready to contact&rdquo;.
            </p>
            {toResearch.length ? (
              <ActionForm action={bulkAnalyze}>
                <div className="overflow-hidden rounded-xl border">
                  <ul className="divide-y">
                    {toResearch.map((c) => (
                      <li key={c.id} className="flex items-center gap-3 p-3">
                        <input type="checkbox" name="ids" value={c.id} defaultChecked={!!c.external_url} disabled={!c.external_url} aria-label={`Select ${leadName(c)}`} />
                        <div className="min-w-0 flex-1">
                          <Link href={`/creators/${c.id}`} className="font-medium hover:underline">
                            {leadName(c)}
                          </Link>
                          <div className="text-xs text-muted-foreground">
                            {[
                              c.platform === "google_maps" ? c.niche ?? "Google Maps" : `${c.platform} · ${compact(c.followers)} followers`,
                              c.external_url ? "has website" : "no website: research can't find an email",
                              c.phone ? `☎︎ ${c.phone}` : null,
                              detectOpportunities(c.opportunity_breakdown)[0] ? `idea: ${detectOpportunities(c.opportunity_breakdown)[0].title}` : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                        </div>
                        <StatusBadge status={c.status} />
                        <OpportunityBadge priority={c.opportunity_priority} score={c.opportunity_score} />
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <SubmitButton size="sm" variant="outline" name="do" value="research" pendingText="Queuing…">
                    Research websites for selected
                  </SubmitButton>
                  <span className="text-xs text-muted-foreground">Reads their website for an email address. Free, no AI used.</span>
                </div>
              </ActionForm>
            ) : (
              <Empty>Every promising lead already has an email.</Empty>
            )}
          </section>
        )}
      </>
    );
  }

  const { data: c } = await supabase.from("creators").select("*").eq("id", creatorId).maybeSingle<Creator>();
  if (!c) return <Empty>Creator not found.</Empty>;
  const [{ data: analysis }, { data: msgs }, { count: sentInitial }] = await Promise.all([
    supabase.from("analyses").select("result, evidence").eq("creator_id", c.id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("messages").select("*").eq("creator_id", c.id).in("state", ["draft", "approved"]).order("created_at", { ascending: false }),
    supabase.from("messages").select("id", { count: "exact", head: true }).eq("creator_id", c.id).eq("kind", "initial").eq("state", "sent"),
  ]);
  const messages = (msgs ?? []) as Message[];
  const batchId = messages[0]?.batch_id;
  const batch = messages.filter((m) => m.batch_id === batchId);
  const meta = (batch[0] as unknown as { meta?: Meta })?.meta ?? {};
  const evidence = new Map([...((analysis?.evidence ?? []) as Evidence[]), ...(meta.evidence ?? [])].map((e) => [e.id, e]));
  const ideas = detectOpportunities(c.opportunity_breakdown);
  const aiOn = modes().ai !== "disabled";
  const blocked = c.status === "do_not_contact" || c.status === "lost";
  const order = ["instagram_dm", "tiktok_dm", "email"];
  const draftEmail = batch.find((m) => m.state === "draft" && m.kind === "initial" && m.channel === "email");
  const draftFollow = batch.find((m) => m.state === "draft" && m.kind === "follow_up");
  const review = draftEmail ? reviewState(meta.review, { subject: draftEmail.subject, body: draftEmail.body, followUp: draftFollow?.body ?? null }) : null;
  const sorted = [...batch].sort((a, b) => (a.kind === b.kind ? order.indexOf(a.channel) - order.indexOf(b.channel) : a.kind === "initial" ? -1 : 1));

  return (
    <>
      <PageHeader
        title={`Outreach for ${c.platform === "google_maps" ? (c.display_name ?? c.handle) : `@${c.handle}`}`}
        description={`${c.platform === "google_maps" ? "Google Maps" : `${c.platform} · ${compact(c.followers)} followers`}${c.business_email ? ` · ${c.business_email}` : ""}`}
      >
        <Link href={`/creators/${c.id}`} className="text-sm underline">
          Lead details
        </Link>
      </PageHeader>

      {blocked && (
        <Card className="mb-4 border-red-300 bg-red-50 dark:bg-red-950/30">
          <CardHeader>
            <CardTitle className="text-sm">This creator is marked “{c.status.replace(/_/g, " ")}”. Outreach is disabled.</CardTitle>
          </CardHeader>
        </Card>
      )}
      {!!sentInitial && (
        <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          An initial message has already been sent to this creator. Only the follow-up can be approved.
        </p>
      )}

      <div className="grid gap-6 xl:grid-cols-[340px_1fr]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Draft messages</CardTitle>
              <CardDescription>
                Template drafts are free: built from the rule-based opportunity and its evidence, no AI. AI drafts use your latest AI analysis.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {ideas.length || analysis ? (
                <ActionForm action={generate} className="space-y-3">
                  <input type="hidden" name="creatorId" value={c.id} />
                  <div className="space-y-1.5">
                    <Label className="text-xs">Writer</Label>
                    <NativeSelect name="engine" defaultValue={ideas.length ? "template" : "ai"} className="w-full">
                      <option value="template" disabled={!ideas.length}>
                        Template, free{ideas.length ? "" : " (no opportunity found yet)"}
                      </option>
                      <option value="ai" disabled={!analysis || !aiOn}>
                        AI{!aiOn ? " (AI is off)" : !analysis ? " (run AI analysis first)" : ""}
                      </option>
                    </NativeSelect>
                  </div>
                  {ideas.length > 0 && (
                    <div className="space-y-1.5">
                      <Label className="text-xs">Lead with (template)</Label>
                      <NativeSelect name="opportunityId" defaultValue={ideas[0].id} className="w-full">
                        {ideas.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.title} ({o.strength})
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label className="text-xs">Collaboration angle</Label>
                    <NativeSelect name="proposition" defaultValue="open" className="w-full">
                      <option value="open">Open conversation (recommended first touch)</option>
                      <option value="mvp">Option A — build a first version</option>
                      <option value="partnership">Option B — partnership</option>
                    </NativeSelect>
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="includeBudget" /> Mention the {BUDGET_RANGE} budget
                  </label>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Extra instructions (AI only, optional)</Label>
                    <Textarea name="extra" rows={2} placeholder="e.g. keep it under 3 sentences; mention I'm also a runner" />
                  </div>
                  {batch.length > 0 && aiOn && (
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" name="fresh" defaultChecked /> Fresh AI generation (skip cache)
                    </label>
                  )}
                  <SubmitButton className="w-full" disabled={blocked} pendingText="Writing…">
                    {batch.length ? "Redraft" : "Draft messages"}
                  </SubmitButton>
                  {batch.length > 0 && <p className="text-xs text-muted-foreground">Redrafting discards current unapproved drafts.</p>}
                </ActionForm>
              ) : (
                <Empty>
                  No software opportunity in the evidence yet. On the <Link href={`/creators/${c.id}`} className="underline">lead page</Link>, research
                  their website or record what you know under “Your evidence”.
                </Empty>
              )}
            </CardContent>
          </Card>

          {analysis && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Analysis highlights</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div>
                  <span className="text-muted-foreground">Niche:</span> {(analysis.result as AnalysisResult).niche.value}
                </div>
                {(analysis.result as AnalysisResult).potential_problems.slice(0, 2).map((p, i) => (
                  <div key={i}>
                    <span className="text-muted-foreground">Possible problem:</span> {p.problem}
                  </div>
                ))}
                {(analysis.result as AnalysisResult).software_ideas.slice(0, 2).map((p, i) => (
                  <div key={i}>
                    <span className="text-muted-foreground">Idea:</span> {p.idea}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>

        <div className="space-y-4">
          {batch.length === 0 ? (
            <Empty>No drafts yet.</Empty>
          ) : (
            <>
              {review && <AiReviewCard state={review} review={meta.review} creatorId={c.id} aiOn={aiOn} />}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">
                    Why this lead{" "}
                    <span className="text-xs font-normal text-muted-foreground">
                      · {meta.engine === "template" ? `template draft: ${meta.opportunity?.title ?? ""}` : "AI draft"}
                    </span>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  {meta.why_good_candidate && (
                    <p>
                      {meta.why_good_candidate.text} <Refs ids={meta.why_good_candidate.evidence} ev={evidence} />
                    </p>
                  )}
                  {meta.observation && (
                    <div className="rounded-lg bg-muted/50 p-3">
                      <div className="text-xs font-medium text-muted-foreground">Observation used in the messages</div>
                      {meta.observation.text} <Refs ids={meta.observation.evidence} ev={evidence} />
                      {meta.observation.evidence.map((id) => (
                        <div key={id} className="mt-1 truncate text-xs text-muted-foreground">
                          {id}: {evidence.get(id)?.text ?? "⚠ not in evidence"}
                        </div>
                      ))}
                    </div>
                  )}
                  {meta.channel_reason && (
                    <p>
                      <span className="font-medium">Recommended channel:</span> {batch.find((m) => m.recommended)?.channel.replace("_", " ")} — {meta.channel_reason}
                    </p>
                  )}
                  {!!meta.issues?.length && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                      <div className="flex items-center gap-1 font-medium">
                        <AlertTriangle className="size-4" /> Review these before approving
                      </div>
                      <ul className="mt-1 list-disc pl-5">
                        {meta.issues.map((i, k) => (
                          <li key={k}>
                            <span className="font-mono text-xs">{i.field}</span>: {i.issue}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </CardContent>
              </Card>

              <div className="grid gap-4 lg:grid-cols-2">
                {sorted.map((m) => {
                  const irrelevant = m.kind === "initial" && m.channel !== "email" && !m.channel.startsWith(c.platform);
                  return (
                    <Card key={m.id} className={irrelevant ? "opacity-60" : undefined}>
                      <CardHeader>
                        <CardTitle className="flex items-center gap-2 text-sm">
                          {TITLES[`${m.kind}:${m.channel}`] ?? m.channel}
                          {m.recommended && (
                            <span className="inline-flex items-center gap-1 rounded bg-primary px-1.5 py-0.5 text-[11px] text-primary-foreground">
                              <Star className="size-3" /> Recommended
                            </span>
                          )}
                          {m.state === "approved" && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] text-emerald-800">Approved</span>}
                        </CardTitle>
                        {irrelevant && <CardDescription>Creator is on {c.platform}; kept for reference.</CardDescription>}
                        {m.channel === "email" && !c.business_email && <CardDescription>No public business email collected.</CardDescription>}
                      </CardHeader>
                      <CardContent>
                        <MessageEditor
                          messageId={m.id}
                          body={m.body}
                          subject={m.subject}
                          showSubject={m.channel === "email"}
                          maxChars={m.kind === "follow_up" ? LIMITS.follow_up : LIMITS[m.channel]}
                          approved={m.state === "approved"}
                          actions={{ save: saveDraft, approve, discard }}
                        />
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
              <p className="text-sm text-muted-foreground">
                Approved messages appear in the{" "}
                <Link href="/inbox" className="underline">
                  Outreach Inbox
                </Link>{" "}
                for sending.
              </p>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function Refs({ ids, ev }: { ids: string[]; ev: Map<string, Evidence> }) {
  return (
    <>
      {ids.map((id) => (
        <span key={id} title={ev.get(id)?.text} className="mr-1 rounded bg-muted px-1 font-mono text-[10px] text-muted-foreground">
          {id}
        </span>
      ))}
    </>
  );
}

const leadName = (c: Creator) => (c.platform === "google_maps" ? (c.display_name ?? c.handle) : `@${c.handle}`);

type MsgRow = { creator_id: string; state: "draft" | "approved" | "sent"; kind: string; channel: string; subject: string | null; body: string; sent_at: string | null; review: StoredReview | null };
type Outreach = { state: "draft" | "approved" | "sent"; sentAt: string | null; review: ReviewState; summary?: string; problems: number };

/** One entry per lead: its most advanced message (sent > approved > draft) and, for drafts, the AI review state. */
function outreachByLead(rows: MsgRow[]): Map<string, Outreach> {
  const order = { draft: 0, approved: 1, sent: 2 };
  const out = new Map<string, Outreach>();
  for (const id of new Set(rows.map((r) => r.creator_id))) {
    const mine = rows.filter((r) => r.creator_id === id);
    const top = mine.reduce((a, b) => (order[b.state] > order[a.state] || (b.state === "sent" && (b.sent_at ?? "") > (a.sent_at ?? "")) ? b : a));
    const email = mine.find((r) => r.state === "draft" && r.kind === "initial" && r.channel === "email");
    const follow = mine.find((r) => r.state === "draft" && r.kind === "follow_up");
    const review = email ? reviewState(email.review ?? undefined, { subject: email.subject, body: email.body, followUp: follow?.body ?? null }) : "pending";
    out.set(id, {
      state: top.state,
      sentAt: top.sent_at,
      review,
      summary: top.state === "draft" && (review === "ok" || review === "needs_changes") ? email?.review?.summary : undefined,
      problems: email?.review?.problems.length ?? 0,
    });
  }
  return out;
}

/** Where outreach to this lead stands: sent (with date), approved, the AI's verdict on the draft, or nothing yet. */
function OutreachTag({ o, lastContactedAt }: { o?: Outreach; lastContactedAt: string | null }) {
  const sentAt = o?.state === "sent" ? (o.sentAt ?? lastContactedAt) : lastContactedAt;
  const [label, tone] = sentAt
    ? [`✓ Sent ${date(sentAt)}`, "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"]
    : o?.state === "approved"
      ? ["Approved · not sent", "bg-sky-100 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300"]
      : o?.state === "draft"
        ? {
            ok: ["AI-checked ✓ · ready to send", "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-300 dark:bg-emerald-950/30 dark:text-emerald-300"],
            needs_changes: [`AI flagged ${o.problems} issue${o.problems === 1 ? "" : "s"}`, "bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200"],
            edited: ["Edited · re-check", "bg-muted text-foreground"],
            pending: ["Draft · awaiting AI check", "bg-muted text-foreground"],
          }[o.review]
        : ["Not contacted", "border text-muted-foreground"];
  return <span className={`inline-flex rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ${tone}`}>{label}</span>;
}

const REVIEW_TONE: Record<ReviewState, string> = {
  ok: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200",
  needs_changes: "border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200",
  edited: "",
  pending: "",
};

/** The AI reviewer's verdict on the current email + follow-up. It never approves: you still click Approve. */
function AiReviewCard({ state, review, creatorId, aiOn }: { state: ReviewState; review?: StoredReview; creatorId: string; aiOn: boolean }) {
  const title = {
    ok: "AI-checked ✓ Looks good to send",
    needs_changes: `AI review: ${review?.problems.length ?? 0} thing${review?.problems.length === 1 ? "" : "s"} to fix before sending`,
    edited: "You edited the drafts since the AI checked them",
    pending: aiOn ? "Waiting for the AI check" : "AI is off: review the drafts yourself",
  }[state];
  return (
    <Card className={REVIEW_TONE[state]}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">{title}</CardTitle>
        {review && (state === "ok" || state === "needs_changes") && <CardDescription className="text-current/80">{review.summary}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {state === "needs_changes" && review && (
          <ul className="list-disc space-y-1 pl-5">
            {review.problems.map((p, k) => (
              <li key={k}>
                <span className="font-mono text-xs">{p.field.replace("_", " ")}</span>: {p.issue}
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-3 text-xs opacity-80">
          {review && <span>Checked {dateTime(review.reviewed_at)}. Nothing is sent until you click Approve.</span>}
          {aiOn && (
            <ActionForm action={reviewNow}>
              <input type="hidden" name="creatorId" value={creatorId} />
              <SubmitButton size="sm" variant="outline" pendingText="Queuing…">
                {state === "pending" ? "Check now" : "Check again"}
              </SubmitButton>
            </ActionForm>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
