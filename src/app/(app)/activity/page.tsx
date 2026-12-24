import { AlertTriangle, CheckCircle2, Circle, CircleDashed, ExternalLink, Hourglass, Loader2, MinusCircle, XCircle } from "lucide-react";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { OpportunityBadge, StatusBadge } from "@/components/badges";
import { Empty, PageHeader, Stat } from "@/components/page-header";
import { QueueSchedule } from "@/components/queue-live";
import { SubmitButton } from "@/components/submit-button";
import { Card } from "@/components/ui/card";
import { date } from "@/lib/format";
import { LEAD_WORK, getActivity, shortReason, type ItemState, type LeadWork, type Run, type RunLead, type StepState } from "@/lib/services/activity";
import { requireUser } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { cancelPendingJobs, processQueue, retryFailedJobs } from "../actions";

const PAGE = 25;
const FILTERS = [
  { value: "", label: "All" },
  { value: "active", label: "In progress" },
  { value: "attention", label: "Needs attention" },
] as const;
const isActive = (r: Run) => ["running", "waiting", "pending"].includes(r.state);
const needsAttention = (r: Run) => r.state === "failed" || r.retryIds.length > 0;

export default async function ActivityPage({ searchParams }: PageProps<"/activity">) {
  const { show = "", limit } = (await searchParams) as { show?: string; limit?: string };
  const { supabase } = await requireUser();
  const { runs, totals, blockers } = await getActivity(supabase);
  const counts = { "": runs.length, active: runs.filter(isActive).length, attention: runs.filter(needsAttention).length };
  const filtered = runs.filter((r) => (show === "active" ? isActive(r) : show === "attention" ? needsAttention(r) : true));
  const max = Math.max(PAGE, Number(limit) || PAGE);
  const visible = filtered.slice(0, max);
  const days = groupByDay(visible);

  return (
    <>
      <PageHeader title="Activity" description="What the app is doing in the background: lead searches, website research, AI analysis, AI draft checks and sent emails.">
        <ActionForm action={processQueue}>
          <SubmitButton size="sm" variant="outline" pendingText="Processing…">
            Process queue now
          </SubmitButton>
        </ActionForm>
      </PageHeader>

      {blockers.map((b) => (
        <div key={b} className="mb-4 flex gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <div>
            <div className="font-medium">Jobs are blocked: {b}</div>
            <div className="mt-0.5">
              Add it to the environment (<code>.env.local</code> locally, Vercel in production), then click <b>Retry failed</b> on the affected run.{" "}
              <Link href="/settings" className="underline">
                Settings
              </Link>{" "}
              shows which integrations are configured.
            </div>
          </div>
        </div>
      ))}

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Waiting" value={totals.waiting} hint={totals.waitingOnApify ? `${totals.waitingOnApify} scraping on Apify` : "Ready to run"} />
        <Stat label="Running" value={totals.running} />
        <Stat label="Finished" value={totals.done} hint={totals.skipped ? `+${totals.skipped} skipped (no email, outside target countries…)` : undefined} />
        <Stat label="Failed" value={totals.failed} hint={totals.failed ? "See “Needs attention”" : "Nothing to fix"} />
      </div>

      <div className="mb-6">
        <QueueSchedule pending={totals.waiting + totals.running} />
      </div>

      <div className="mb-4 inline-flex rounded-lg border bg-muted/40 p-1 text-sm">
        {FILTERS.map((f) => (
          <Link
            key={f.value}
            href={f.value ? `/activity?show=${f.value}` : "/activity"}
            className={cn(
              "flex items-center gap-2 rounded-md px-3 py-1.5 transition-colors",
              show === f.value ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {f.label}
            <span className={cn("rounded-full px-1.5 text-[11px] tabular-nums", f.value === "attention" && counts.attention ? "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300" : "bg-muted-foreground/15")}>
              {counts[f.value]}
            </span>
          </Link>
        ))}
      </div>

      {visible.length ? (
        <div className="space-y-6">
          {days.map(([day, list]) => (
            <section key={day}>
              <h2 className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{day}</h2>
              <div className="space-y-2">
                {list.map((r) => (
                  <RunCard key={r.id} run={r} />
                ))}
              </div>
            </section>
          ))}
          {filtered.length > visible.length && (
            <Link href={`/activity?${new URLSearchParams({ ...(show ? { show } : {}), limit: String(max + PAGE) })}`} className="block text-center text-sm text-muted-foreground underline">
              Show older ({filtered.length - visible.length} more)
            </Link>
          )}
        </div>
      ) : (
        <Empty>
          {show === "attention" ? (
            "Nothing needs your attention."
          ) : show === "active" ? (
            "Nothing is running or waiting."
          ) : (
            <>
              Nothing has run yet. Start a search from{" "}
              <Link href="/discovery" className="underline">
                Discovery
              </Link>
              .
            </>
          )}
        </Empty>
      )}
    </>
  );
}

/** Runs are newest first; label each day Today, Yesterday or the date (UTC days, matching how runs are grouped). */
function groupByDay(runs: Run[]): [string, Run[]][] {
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const out = new Map<string, Run[]>();
  for (const r of runs) {
    const d = r.createdAt.slice(0, 10);
    const label = d === today ? "Today" : d === yesterday ? "Yesterday" : date(`${d}T12:00:00Z`);
    out.set(label, [...(out.get(label) ?? []), r]);
  }
  return [...out];
}

const STATE: Record<StepState, { icon: typeof Circle; tone: string; label: string }> = {
  pending: { icon: CircleDashed, tone: "text-muted-foreground", label: "Not started" },
  waiting: { icon: Hourglass, tone: "text-sky-600 dark:text-sky-400", label: "In progress" },
  running: { icon: Loader2, tone: "text-sky-600 dark:text-sky-400", label: "Running" },
  done: { icon: CheckCircle2, tone: "text-emerald-600 dark:text-emerald-400", label: "Done" },
  failed: { icon: XCircle, tone: "text-red-600 dark:text-red-400", label: "Failed" },
  skipped: { icon: MinusCircle, tone: "text-muted-foreground", label: "Skipped" },
};

const KIND: Record<Run["kind"], string> = { maps: "Google Maps", youtube: "YouTube", social: "Social", background: "Background" };
const time = (iso: string) => new Date(iso).toLocaleTimeString("en", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }) + " UTC";

function RunCard({ run }: { run: Run }) {
  const st = STATE[run.state];
  const open = isActive(run) || needsAttention(run);
  const last = run.steps.at(-1);
  return (
    <Card className="gap-0 py-0">
      <details open={open} className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 select-none">
          <st.icon className={cn("size-4 shrink-0", st.tone, run.state === "running" && "animate-spin")} aria-label={st.label} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{run.title}</span>
              {run.subtitle && <span className="text-sm text-muted-foreground">{run.subtitle}</span>}
              <span className="rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground">{KIND[run.kind]}</span>
            </div>
            {!open && last && <div className="truncate text-xs text-muted-foreground">{last.detail}</div>}
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">{time(run.createdAt)}</span>
          <span className="text-muted-foreground transition-transform group-open:rotate-90">›</span>
        </summary>

        <div className="space-y-4 border-t px-4 py-4">
          <ol className="relative space-y-3 border-l pl-5">
            {run.steps.map((s, i) => {
              const ss = STATE[s.state];
              return (
                <li key={i} className="relative">
                  <ss.icon className={cn("absolute top-0.5 -left-[27px] size-4 bg-card", ss.tone, s.state === "running" && "animate-spin")} />
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{s.label}</span>
                    <span className={cn("text-xs", ss.tone)}>{ss.label}</span>
                    {s.apifyRunId && (
                      <a href={`https://console.apify.com/view/runs/${s.apifyRunId}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground underline">
                        Apify run <ExternalLink className="size-3" />
                      </a>
                    )}
                  </div>
                  {s.detail && <p className="text-sm text-muted-foreground">{s.detail}</p>}
                  {s.error && <p className="mt-1 rounded-md bg-red-50 px-2 py-1 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">{s.error}</p>}
                </li>
              );
            })}
          </ol>

          {run.next && <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm">→ {run.next}</p>}

          {(run.retryIds.length > 0 || run.pendingIds.length > 0) && (
            <div className="flex gap-2">
              {run.retryIds.length > 0 && (
                <ActionForm action={retryFailedJobs}>
                  <input type="hidden" name="jobIds" value={run.retryIds.join(",")} />
                  <SubmitButton size="sm" variant="outline" pendingText="Re-queuing…">
                    Retry {run.retryIds.length} failed
                  </SubmitButton>
                </ActionForm>
              )}
              {run.pendingIds.length > 0 && (
                <ActionForm action={cancelPendingJobs}>
                  <input type="hidden" name="jobIds" value={run.pendingIds.join(",")} />
                  <SubmitButton size="sm" variant="ghost" pendingText="Cancelling…">
                    Cancel {run.pendingIds.length} pending
                  </SubmitButton>
                </ActionForm>
              )}
            </div>
          )}

          {run.leads.length > 0 && <LeadTable leads={run.leads} />}
        </div>
      </details>
    </Card>
  );
}

const WORK_COLUMN: Record<LeadWork, string> = { research: "Website", analysis: "AI analysis", draft: "Drafts", review: "AI check", send: "Email" };
const ITEM: Record<Exclude<ItemState, "off">, [string, string]> = {
  queued: ["Waiting", "text-sky-600 dark:text-sky-400"],
  running: ["Running", "text-sky-600 dark:text-sky-400"],
  done: ["Done", "text-emerald-600 dark:text-emerald-400"],
  failed: ["Failed", "text-red-600 dark:text-red-400"],
  skipped: ["Skipped", "text-muted-foreground"],
};

function LeadTable({ leads }: { leads: RunLead[] }) {
  const cols = LEAD_WORK.filter((w) => leads.some((c) => c[w] !== "off"));
  return (
    <details className="group/leads rounded-lg border" open={leads.length <= 8}>
      <summary className="cursor-pointer list-none px-3 py-2 text-sm font-medium select-none">
        <span className="mr-1 inline-block transition-transform group-open/leads:rotate-90">›</span>
        {leads.length} lead{leads.length === 1 ? "" : "s"}
        <span className="ml-2 font-normal text-muted-foreground">
          {leads.filter((c) => c.business_email).length} with email · {leads.filter((c) => c.opportunity_priority === "high").length} high opportunity
        </span>
      </summary>
      <div className="max-h-[420px] overflow-auto border-t">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-muted/80 text-left text-xs text-muted-foreground backdrop-blur">
            <tr>
              <th className="p-2">Lead</th>
              <th className="p-2">Opportunity</th>
              <th className="p-2">Status</th>
              {cols.map((w) => (
                <th key={w} className="p-2">
                  {WORK_COLUMN[w]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {leads.map((c) => (
              <tr key={c.id} className="hover:bg-muted/40">
                <td className="p-2">
                  <Link href={`/creators/${c.id}`} className="font-medium hover:underline">
                    {c.name}
                  </Link>
                  <div className="text-xs text-muted-foreground">{c.business_email ?? "no email"}</div>
                </td>
                <td className="p-2">
                  <OpportunityBadge priority={c.opportunity_priority} score={c.opportunity_score} />
                </td>
                <td className="p-2">
                  <StatusBadge status={c.status} />
                </td>
                {cols.map((w) => (
                  <td key={w} className="p-2 text-xs" title={c.notes[w]}>
                    <WorkCell lead={c} work={w} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function WorkCell({ lead, work }: { lead: RunLead; work: LeadWork }) {
  const s = lead[work];
  if (s === "off") return <span className="text-muted-foreground">—</span>;
  const [label, tone] = ITEM[s];
  if (s === "done" && (work === "draft" || work === "review"))
    return (
      <Link href={`/messages?creator=${lead.id}`} className={cn("underline", tone)}>
        {work === "review" ? "Checked · open" : "Open drafts"}
      </Link>
    );
  return <span className={tone}>{s === "skipped" && lead.notes[work] ? `Skipped: ${shortReason(lead.notes[work]!)}` : label}</span>;
}

