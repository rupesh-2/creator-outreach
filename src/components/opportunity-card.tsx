import { ExternalLink, Globe } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { OpportunityBadge } from "@/components/badges";
import { SubmitButton } from "@/components/submit-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { dateTime } from "@/lib/format";
import type { EvidenceCategory, OpportunityBreakdown } from "@/lib/scoring/opportunity";
import { cn } from "@/lib/utils";
import { adjustOpportunity, researchWebsite } from "@/app/(app)/actions";

type WebPageRow = { url: string; final_url: string | null; status: string; title: string | null; error: string | null; fetched_at: string };
type AdjustmentRow = { delta: number; reason: string; created_at: string };

const CATEGORY: Record<EvidenceCategory, [string, string]> = {
  confirmed: ["Confirmed", "text-emerald-700 dark:text-emerald-400"],
  observed: ["Observed", "text-sky-700 dark:text-sky-400"],
  hypothesis: ["Hypothesis", "text-amber-700 dark:text-amber-400"],
};

const SOURCE: Record<string, string> = { bio: "Bio", caption: "Post", website: "Website", link: "Link", metrics: "Metrics", profile: "Listing/profile", manual: "You", import: "Import", ai: "AI (cited)" };

/** Software Opportunity Score with its factors, the evidence behind every point, website research, and adjustments. */
export function OpportunityCard({
  creatorId,
  score,
  priority,
  breakdown,
  pages,
  adjustments,
}: {
  creatorId: string;
  score: number | null;
  priority: string | null;
  breakdown: OpportunityBreakdown | null;
  pages: WebPageRow[];
  adjustments: AdjustmentRow[];
}) {
  const reasons = breakdown?.factors.filter((f) => f.points > 0) ?? [];
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            Software opportunity <OpportunityBadge priority={priority} score={score} />
          </CardTitle>
          <CardDescription>
            How strongly the evidence points to a real business with problems software could solve. Points only come from quoted evidence —
            never from niche alone, never from hypotheses. Each phrase or link counts once.
          </CardDescription>
        </div>
        <ActionForm action={researchWebsite}>
          <input type="hidden" name="creatorId" value={creatorId} />
          <SubmitButton size="sm" variant="outline" pendingText="Researching…">
            <Globe className="size-4" /> {pages.length ? "Re-check website" : "Research website"}
          </SubmitButton>
          {pages.length > 0 && <input type="hidden" name="force" value="on" />}
        </ActionForm>
      </CardHeader>
      <CardContent className="space-y-4">
        {!breakdown ? (
          <p className="text-sm text-muted-foreground">Not scored yet. Use “Research website”, or “Rescore all” in Discovery.</p>
        ) : (
          <>
            {reasons.length > 0 ? (
              <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
                <span className="font-medium">Why this prospect: </span>
                {reasons.map((f) => f.evidence.map((e) => e.signal).join(", ")).join("; ")}.
              </p>
            ) : (
              <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                No business evidence found yet{breakdown.sources.pages ? "" : " — their website / link-in-bio hasn't been researched"}.
              </p>
            )}
            <ul className="divide-y rounded-lg border">
              {breakdown.factors.map((f) => (
                <li key={f.key}>
                  <details className="group">
                    <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-2 text-sm select-none">
                      <span className={cn("w-14 text-right font-medium tabular-nums", f.points === 0 && "text-muted-foreground")}>
                        {Math.round(f.points * 10) / 10}/{f.max}
                      </span>
                      <span className="flex-1">{f.label}</span>
                      <span className="text-xs text-muted-foreground">{f.evidence.length ? `${f.evidence.length} evidence` : "no evidence"}</span>
                      <span className="text-muted-foreground transition-transform group-open:rotate-90">›</span>
                    </summary>
                    <div className="space-y-2 px-3 pb-3 pl-[4.5rem] text-sm">
                      <p className="text-xs text-muted-foreground">{f.explanation}</p>
                      {f.evidence.map((e, i) => (
                        <div key={i} className="rounded-md border px-2 py-1.5">
                          <div className="flex flex-wrap items-center gap-2 text-[11px] uppercase tracking-wide">
                            <span className={cn("font-medium", CATEGORY[e.category][1])}>{CATEGORY[e.category][0]}</span>
                            <span className="text-muted-foreground">{SOURCE[e.source] ?? e.source}</span>
                            <span className="text-muted-foreground normal-case">· {e.signal}</span>
                            {e.date && <span className="text-muted-foreground">· {e.date}</span>}
                            {e.url && (
                              <a href={e.url} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-muted-foreground normal-case underline">
                                source <ExternalLink className="size-3" />
                              </a>
                            )}
                          </div>
                          <p className="mt-0.5 break-words">“{e.excerpt}”</p>
                        </div>
                      ))}
                    </div>
                  </details>
                </li>
              ))}
            </ul>
            {breakdown.hypotheses && breakdown.hypotheses.length > 0 && (
              <div className="text-sm">
                <div className="mb-1 text-xs font-medium">Hypotheses (not scored)</div>
                <ul className="space-y-1 text-xs text-muted-foreground">
                  {breakdown.hypotheses.map((h, i) => (
                    <li key={i}>
                      <span className={CATEGORY.hypothesis[1]}>Hypothesis</span> · {SOURCE[h.source] ?? h.source} · “{h.excerpt}”
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {breakdown.version < 2
                ? "Scored with the old rules: use “Rescore all” in Discovery to update."
                : `Bands: high ≥ ${breakdown.thresholds?.high ?? 80}, promising ≥ ${breakdown.thresholds?.promising ?? 65}, needs research ≥ ${breakdown.thresholds?.research ?? 50}. Leads at or above “needs research” move from research pending to qualified.`}
            </p>
          </>
        )}

        {pages.length > 0 && (
          <div className="text-xs">
            <div className="mb-1 font-medium">Researched pages</div>
            <ul className="space-y-0.5 text-muted-foreground">
              {pages.map((p) => (
                <li key={p.url} className="flex flex-wrap gap-x-2">
                  <a href={p.final_url ?? p.url} target="_blank" rel="noreferrer" className="max-w-80 truncate underline">
                    {p.title || p.final_url || p.url}
                  </a>
                  <span className={p.status === "ok" ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}>
                    {p.status === "ok" ? "read" : p.error ?? p.status}
                  </span>
                  <span>· {dateTime(p.fetched_at)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <details className="text-sm">
          <summary className="cursor-pointer font-medium">
            Adjust score manually {breakdown?.adjustment ? <span className="font-normal text-muted-foreground">(net {breakdown.adjustment > 0 ? "+" : ""}{breakdown.adjustment})</span> : null}
          </summary>
          <ActionForm action={adjustOpportunity} className="mt-2 flex flex-wrap items-end gap-2" resetOnSuccess>
            <input type="hidden" name="creatorId" value={creatorId} />
            <Input name="delta" type="number" min={-100} max={100} required placeholder="+10" className="w-24" aria-label="Adjustment" />
            <Input name="reason" required placeholder="Why — e.g. confirmed on a call they book clients by DM" className="min-w-64 flex-1" aria-label="Reason" />
            <SubmitButton size="sm" variant="outline">
              Apply
            </SubmitButton>
          </ActionForm>
          {adjustments.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
              {adjustments.map((a, i) => (
                <li key={i}>
                  <span className="font-medium tabular-nums">{a.delta > 0 ? `+${a.delta}` : a.delta}</span> — {a.reason} · {dateTime(a.created_at)}
                </li>
              ))}
            </ul>
          )}
        </details>
      </CardContent>
    </Card>
  );
}
