import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { AnalysisView } from "@/components/analysis-view";
import { ConfidenceTag, OpportunityBadge, PriorityBadge, StatusBadge } from "@/components/badges";
import { EvidenceCard } from "@/components/evidence-card";
import { IdeasCard } from "@/components/ideas-card";
import { ProposalsCard } from "@/components/proposals-card";
import { detectOpportunities } from "@/lib/opportunities/rules";
import { OpportunityCard } from "@/components/opportunity-card";
import { NativeSelect } from "@/components/native-select";
import { Empty, Stat } from "@/components/page-header";
import { SubmitButton } from "@/components/submit-button";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { AnalysisResult } from "@/lib/ai/analysis";
import type { Evidence } from "@/lib/ai/evidence";
import { compact, date, dateTime, pct } from "@/lib/format";
import { requireUser } from "@/lib/supabase/server";
import { CREATOR_STATUSES, PLATFORM_LABELS, STATUS_LABELS, type Creator, type CreatorPost, type Message, type Proposal } from "@/lib/types";
import { addNote, analyze, markDoNotContact, recordReply, saveCrmFields, updateStatus } from "../../actions";

export default async function CreatorPage({ params }: PageProps<"/creators/[id]">) {
  const { id } = await params;
  const { supabase } = await requireUser();
  const { data: c } = await supabase.from("creators").select("*").eq("id", id).maybeSingle<Creator>();
  if (!c) notFound();

  const [{ data: posts }, { data: analysis }, { data: messages }, { data: events }, { data: webPages }, { data: adjustments }, evidence, proposals] = await Promise.all([
    supabase.from("creator_posts").select("*").eq("creator_id", id).order("posted_at", { ascending: false, nullsFirst: false }).limit(30),
    supabase.from("analyses").select("*").eq("creator_id", id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("messages").select("*").eq("creator_id", id).neq("state", "discarded").order("created_at", { ascending: false }),
    supabase.from("contact_events").select("*").eq("creator_id", id).order("occurred_at", { ascending: false }).limit(100),
    supabase.from("web_pages").select("url, final_url, status, title, error, fetched_at").eq("creator_id", id).order("fetched_at", { ascending: false }),
    supabase.from("score_adjustments").select("delta, reason, created_at").eq("creator_id", id).order("created_at", { ascending: false }),
    supabase
      .from("evidence")
      .select("id, category, factor, signal, excerpt, url, evidence_date, created_by, created_at")
      .eq("creator_id", id)
      .order("created_at", { ascending: false }),
    supabase.from("proposals").select("*").eq("creator_id", id).order("created_at", { ascending: false }),
  ]);
  const dnc = c.status === "do_not_contact";
  const biz = c.platform === "google_maps";
  const sb = c.score_breakdown;
  const ideas = detectOpportunities(c.opportunity_breakdown);

  return (
    <>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{biz ? c.display_name ?? c.handle : `@${c.handle}`}</h1>
            <a href={c.profile_url} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-foreground">
              <ExternalLink className="size-4" />
            </a>
          </div>
          <p className="text-sm text-muted-foreground">
            {biz ? (
              <>
                {[c.niche, c.address].filter(Boolean).join(" · ")}
                {c.phone && <> · {c.phone}</>}
                {c.business_email && <> · {c.business_email}</>}
                {c.external_url ? (
                  <>
                    {" · "}
                    <a href={c.external_url} target="_blank" rel="noreferrer" className="underline">
                      website
                    </a>
                  </>
                ) : (
                  " · no website"
                )}
              </>
            ) : (
              <>
                {c.display_name} · {PLATFORM_LABELS[c.platform]} {c.business_email && <>· {c.business_email}</>}
              </>
            )}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <StatusBadge status={c.status} />
            <span className="text-xs text-muted-foreground">Opportunity</span>
            <OpportunityBadge priority={c.opportunity_priority} score={c.opportunity_score} />
            <span className="text-xs text-muted-foreground">{biz ? "Fit" : "Quality"}</span>
            <PriorityBadge priority={c.priority} score={c.score} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ActionForm action={updateStatus} className="flex items-center gap-2">
            <input type="hidden" name="creatorId" value={c.id} />
            <NativeSelect name="status" defaultValue={c.status} disabled={dnc}>
              {CREATOR_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </NativeSelect>
            <SubmitButton size="sm" variant="outline" disabled={dnc}>
              Update
            </SubmitButton>
          </ActionForm>
          <ActionForm action={analyze}>
            <input type="hidden" name="creatorId" value={c.id} />
            {analysis && <input type="hidden" name="fresh" value="on" />}
            <SubmitButton size="sm" variant="outline" pendingText="Analyzing…">
              {analysis ? "Re-run analysis" : "Run AI analysis"}
            </SubmitButton>
          </ActionForm>
          <Button size="sm" disabled={dnc || (!analysis && !ideas.length)} render={<Link href={`/messages?creator=${c.id}`} />}>
            Write outreach
          </Button>
        </div>
      </div>

      {biz ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Google reviews" value={compact(c.review_count)} />
          <Stat label="Rating" value={c.rating != null ? `${Number(c.rating).toFixed(1)}★` : "—"} />
          <Stat label="Website" value={<span className="text-base">{c.external_url ? "Yes" : "None listed"}</span>} />
          <Stat label="Last contacted" value={<span className="text-base">{date(c.last_contacted_at)}</span>} hint={`follow-up ${date(c.follow_up_at)}`} />
        </div>
      ) : (
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Followers" value={compact(c.followers)} hint={`following ${compact(c.following)}`} />
        <Stat label="Median views" value={compact(c.median_views)} hint={`avg ${compact(c.avg_views)}`} />
        <Stat label="Engagement" value={pct(c.engagement_rate)} hint="(likes+comments)/views" />
        <Stat label="Posts / 30 days" value={c.posts_last_30d ?? "—"} hint={`last ${date(c.last_posted_at)}`} />
        <Stat label="Total posts" value={compact(c.total_posts)} />
        <Stat label="Last contacted" value={<span className="text-base">{date(c.last_contacted_at)}</span>} hint={`follow-up ${date(c.follow_up_at)}`} />
      </div>
      )}

      {c.bio && !biz && <p className="mt-4 rounded-lg bg-muted/40 p-3 text-sm whitespace-pre-line">{c.bio}</p>}
      <p className="mt-2 text-xs text-muted-foreground">
        Source: {c.data_source}
        {c.source_ref ? ` (${c.source_ref})` : ""} · collected {dateTime(c.collected_at)} · permission: {c.data_permission}
      </p>

      <div className="mt-6 grid gap-6 xl:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          <OpportunityCard
            creatorId={c.id}
            score={c.opportunity_score ?? null}
            priority={c.opportunity_priority ?? null}
            breakdown={c.opportunity_breakdown ?? null}
            pages={webPages ?? []}
            adjustments={adjustments ?? []}
          />
          <IdeasCard creatorId={c.id} ideas={ideas} blocked={dnc || c.status === "lost"} />
          <EvidenceCard creatorId={c.id} rows={evidence.data ?? []} unavailable={!!evidence.error} />
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {biz ? "Business quality" : "Creator quality"} {sb && <span className="text-muted-foreground">— {sb.total}/100</span>}
              </CardTitle>
              <CardDescription>
                Is this a credible, reachable lead? Deterministic, from collected data and your evidence; weights are set in Settings.
                {sb?.version !== 2 && sb ? " Scored with the old rules — use “Rescore all” in Discovery to update." : ""}
                {!biz && " Red-flag patterns are signals only, not verification."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {sb ? (
                <>
                  <ul className="space-y-3">
                    {sb.components.map((x) => (
                      <li key={x.key} className={x.applicable === false ? "opacity-60" : undefined}>
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <span className="font-medium">{x.label}</span>
                          <span className="flex items-center gap-2">
                            {x.applicable === false ? (
                              <span className="text-xs text-muted-foreground">not applicable</span>
                            ) : (
                              <>
                                <ConfidenceTag c={x.confidence} />
                                <span className="tabular-nums">
                                  {Math.round(x.points * 10) / 10}/{x.max}
                                </span>
                              </>
                            )}
                          </span>
                        </div>
                        {x.applicable !== false && x.max > 0 && (
                          <div className="mt-1 h-1.5 rounded-full bg-muted">
                            <div className="h-1.5 rounded-full bg-primary" style={{ width: `${(x.points / x.max) * 100}%` }} />
                          </div>
                        )}
                        <p className="mt-1 text-xs text-muted-foreground">{x.reason}</p>
                      </li>
                    ))}
                  </ul>
                  {sb.warnings.length > 0 && (
                    <ul className="mt-3 list-disc space-y-0.5 pl-5 text-xs text-amber-700 dark:text-amber-400">
                      {sb.warnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <Empty>Not scored yet.</Empty>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">AI analysis</CardTitle>
              {analysis && (
                <CardDescription>
                  {analysis.provider} · {analysis.model} · {dateTime(analysis.created_at)}
                </CardDescription>
              )}
            </CardHeader>
            <CardContent>
              {analysis ? (
                <AnalysisView result={analysis.result as AnalysisResult} evidence={analysis.evidence as Evidence[]} dropped={analysis.dropped_claims} />
              ) : (
                <Empty>No analysis yet. Run it to get niche, themes, problems and collaboration ideas — all cited to collected data.</Empty>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Recent posts ({posts?.length ?? 0})</CardTitle>
            </CardHeader>
            <CardContent>
              {posts?.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="text-left text-xs text-muted-foreground">
                      <tr>
                        <th className="py-1">Date</th>
                        <th>Caption</th>
                        <th className="text-right">Views</th>
                        <th className="text-right">Likes</th>
                        <th className="text-right">Comments</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {(posts as CreatorPost[]).map((p) => (
                        <tr key={p.id}>
                          <td className="py-1.5 pr-2 whitespace-nowrap">{date(p.posted_at)}</td>
                          <td className="max-w-md truncate pr-2">
                            <a href={p.url} target="_blank" rel="noreferrer" className="hover:underline">
                              {p.caption || p.url}
                            </a>
                          </td>
                          <td className="text-right tabular-nums">{compact(p.views)}</td>
                          <td className="text-right tabular-nums">{compact(p.likes)}</td>
                          <td className="text-right tabular-nums">{compact(p.comments)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty>No post-level data collected.</Empty>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <ProposalsCard
            creatorId={c.id}
            proposals={(proposals.data ?? []) as Proposal[]}
            unavailable={!!proposals.error}
            suggestedTitle={ideas[0]?.title}
            blocked={dnc}
          />
          <Card>
            <CardHeader>
              <CardTitle className="text-base">CRM</CardTitle>
            </CardHeader>
            <CardContent>
              <ActionForm action={saveCrmFields} className="space-y-3">
                <input type="hidden" name="creatorId" value={c.id} />
                <div className="space-y-1.5">
                  <Label className="text-xs">Follow-up date</Label>
                  <Input type="date" name="follow_up_at" defaultValue={c.follow_up_at ?? ""} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Expected budget (USD)</Label>
                    <Input type="number" name="expected_value_usd" min={0} step="1" defaultValue={c.expected_value_usd ?? ""} placeholder="e.g. 800" />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Actual project value (USD)</Label>
                    <Input type="number" name="deal_value_usd" min={0} step="1" defaultValue={c.deal_value_usd ?? ""} placeholder="when won" />
                  </div>
                </div>
                {(c.status === "lost" || c.lost_reason) && (
                  <div className="space-y-1.5">
                    <Label className="text-xs">Lost reason</Label>
                    <Input name="lost_reason" defaultValue={c.lost_reason ?? ""} placeholder="e.g. no budget, went with someone else" />
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label className="text-xs">Collaboration opportunities</Label>
                  <Textarea name="collaboration_opportunities" rows={4} defaultValue={c.collaboration_opportunities ?? ""} />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Notes</Label>
                  <Textarea name="notes" rows={4} defaultValue={c.notes ?? ""} />
                </div>
                <SubmitButton size="sm">Save</SubmitButton>
              </ActionForm>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Log a reply</CardTitle>
              <CardDescription>Paste their reply. Status updates automatically from sentiment.</CardDescription>
            </CardHeader>
            <CardContent>
              <ActionForm action={recordReply} className="space-y-2" resetOnSuccess>
                <input type="hidden" name="creatorId" value={c.id} />
                <Textarea name="body" rows={3} placeholder="Their reply…" required />
                <div className="flex gap-2">
                  <NativeSelect name="channel" defaultValue={c.business_email ? "email" : c.platform === "instagram" ? "instagram_dm" : "tiktok_dm"}>
                    <option value="email">Email</option>
                    <option value="instagram_dm">Instagram DM</option>
                    <option value="tiktok_dm">TikTok DM</option>
                  </NativeSelect>
                  <NativeSelect name="sentiment" defaultValue="neutral">
                    <option value="positive">Positive</option>
                    <option value="neutral">Neutral</option>
                    <option value="negative">Not interested</option>
                  </NativeSelect>
                  <SubmitButton size="sm">Log</SubmitButton>
                </div>
              </ActionForm>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Timeline</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <ActionForm action={addNote} className="flex gap-2" resetOnSuccess>
                <input type="hidden" name="creatorId" value={c.id} />
                <NativeSelect name="type" defaultValue="note">
                  <option value="note">Note</option>
                  <option value="meeting">Meeting</option>
                </NativeSelect>
                <Input name="body" placeholder="Add to timeline…" required />
                <SubmitButton size="sm" variant="outline">
                  Add
                </SubmitButton>
              </ActionForm>
              <ul className="space-y-2 text-sm">
                {(events ?? []).map((e) => (
                  <li key={e.id} className="border-l-2 pl-3">
                    <div className="text-xs text-muted-foreground">
                      {dateTime(e.occurred_at)} · {e.type.replace(/_/g, " ")}
                      {e.sentiment ? ` · ${e.sentiment}` : ""}
                    </div>
                    <div className="whitespace-pre-line">
                      {e.type === "status_change" ? `${e.from_status ? STATUS_LABELS[e.from_status as keyof typeof STATUS_LABELS] : "—"} → ${STATUS_LABELS[e.to_status as keyof typeof STATUS_LABELS]}` : e.body}
                    </div>
                  </li>
                ))}
                {!events?.length && <li className="text-muted-foreground">No activity yet.</li>}
              </ul>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Messages ({messages?.length ?? 0})</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="space-y-3 text-sm">
                {((messages ?? []) as Message[]).map((m) => (
                  <li key={m.id} className="rounded-lg border p-2">
                    <div className="mb-1 text-xs text-muted-foreground">
                      {m.kind} · {m.channel.replace("_", " ")} · {m.state}
                      {m.sent_at ? ` · ${dateTime(m.sent_at)}` : ""}
                    </div>
                    {m.subject && <div className="font-medium">{m.subject}</div>}
                    <div className="line-clamp-4 whitespace-pre-line">{m.sent_body ?? m.body}</div>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          {!dnc && (
            <ActionForm action={markDoNotContact} className="flex gap-2">
              <input type="hidden" name="creatorId" value={c.id} />
              <Input name="reason" placeholder="Reason (optional)" />
              <SubmitButton size="sm" variant="destructive">
                Do not contact
              </SubmitButton>
            </ActionForm>
          )}
        </div>
      </div>
    </>
  );
}
