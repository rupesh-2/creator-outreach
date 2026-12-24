import { AlertTriangle, Star } from "lucide-react";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { PriorityBadge, StatusBadge } from "@/components/badges";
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
import { modes } from "@/lib/modes";
import { detectOpportunities } from "@/lib/opportunities/rules";
import { compact, date } from "@/lib/format";
import { requireUser } from "@/lib/supabase/server";
import { ACTIVE_STATUSES, PRE_CONTACT_STATUSES, type Creator, type Message } from "@/lib/types";
import { approve, discard, generate, saveDraft } from "../actions";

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
}

export default async function MessagesPage({ searchParams }: PageProps<"/messages">) {
  const { creator: creatorId, view } = (await searchParams) as { creator?: string; view?: string };
  const { supabase } = await requireUser();

  if (!creatorId) {
    const contacted = view === "contacted";
    const TODO_STATUSES = PRE_CONTACT_STATUSES.filter((st) => st !== "discovered");
    const todoQuery = (cols: string, head = false) =>
      supabase.from("creators").select(cols, { count: "exact", head }).in("status", TODO_STATUSES).is("last_contacted_at", null);
    const doneQuery = (cols: string, head = false) =>
      supabase.from("creators").select(cols, { count: "exact", head }).or(`last_contacted_at.not.is.null,status.in.(${[...ACTIVE_STATUSES, "won", "lost"].join(",")})`);
    const [{ data }, { count: todoCount }, { count: doneCount }] = await Promise.all([
      contacted
        ? doneQuery("*").order("last_contacted_at", { ascending: false, nullsFirst: false }).limit(100)
        : todoQuery("*").order("status", { ascending: false }).order("score", { ascending: false }).limit(100),
      todoQuery("id", true),
      doneQuery("id", true),
    ]);
    const list = (data ?? []) as unknown as Creator[];
    const { data: msgRows } = list.length
      ? await supabase.from("messages").select("creator_id, state, sent_at").in("creator_id", list.map((c) => c.id)).in("state", ["draft", "approved", "sent"])
      : { data: [] };
    const outreach = new Map<string, OutreachState>();
    for (const m of (msgRows ?? []) as { creator_id: string; state: "draft" | "approved" | "sent"; sent_at: string | null }[]) {
      const prev = outreach.get(m.creator_id);
      const rank = { draft: 0, approved: 1, sent: 2 };
      if (!prev || rank[m.state] > rank[prev.state] || (m.state === "sent" && (m.sent_at ?? "") > (prev.sentAt ?? "")))
        outreach.set(m.creator_id, { state: m.state, sentAt: m.sent_at });
    }
    return (
      <>
        <PageHeader title="Message Generator" description="Pick a lead to draft and review personalised outreach. Template drafts are free and need no AI." />
        <div className="mb-3 inline-flex rounded-lg border bg-muted/40 p-1 text-sm">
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
        {list.length ? (
          <div className="overflow-hidden rounded-xl border">
            <ul className="divide-y">
              {list.map((c) => (
                <li key={c.id}>
                  <Link href={`/messages?creator=${c.id}`} className="flex items-center gap-3 p-3 hover:bg-muted/40">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{c.platform === "google_maps" ? (c.display_name ?? c.handle) : `@${c.handle}`}</div>
                      <div className="text-xs text-muted-foreground">
                        {c.platform === "google_maps" ? "Google Maps" : `${c.platform} · ${compact(c.followers)} followers`} {c.business_email ? "· has business email" : ""}
                        {detectOpportunities(c.opportunity_breakdown)[0] && <> · idea: {detectOpportunities(c.opportunity_breakdown)[0].title}</>}
                      </div>
                    </div>
                    <OutreachTag state={outreach.get(c.id)} lastContactedAt={c.last_contacted_at} />
                    <StatusBadge status={c.status} />
                    <PriorityBadge priority={c.priority} score={c.score} />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <Empty>{contacted ? "You haven't contacted anyone yet. Leads move here once a message is marked sent." : "No leads left to contact in research, qualified or ready-for-review stages."}</Empty>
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

type OutreachState = { state: "draft" | "approved" | "sent"; sentAt: string | null };

/** Where outreach to this lead stands: sent (with date), approved but not sent, drafted, or nothing yet. */
function OutreachTag({ state, lastContactedAt }: { state?: OutreachState; lastContactedAt: string | null }) {
  const sentAt = state?.state === "sent" ? (state.sentAt ?? lastContactedAt) : lastContactedAt;
  const [label, tone] = sentAt
    ? [`✓ Sent ${date(sentAt)}`, "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"]
    : state?.state === "approved"
      ? ["Approved · not sent", "bg-sky-100 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300"]
      : state?.state === "draft"
        ? ["Draft ready · not sent", "bg-muted text-foreground"]
        : ["Not contacted", "border text-muted-foreground"];
  return <span className={`inline-flex rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ${tone}`}>{label}</span>;
}
