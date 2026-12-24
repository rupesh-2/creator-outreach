import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { Empty, PageHeader, Stat } from "@/components/page-header";
import { SubmitButton } from "@/components/submit-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { money, pct } from "@/lib/format";
import { revenueReport, STAGE_PROBABILITY, type DealRow } from "@/lib/services/revenue";
import { getSettings } from "@/lib/services/settings";
import { requireUser } from "@/lib/supabase/server";
import { STATUS_LABELS, type CreatorStatus } from "@/lib/types";
import { saveGoals } from "../actions";

const DEAL_STATUSES: CreatorStatus[] = ["interested", "discovery_call_scheduled", "proposal_sent", "negotiation", "won", "lost"];

export default async function RevenuePage() {
  const { supabase, user } = await requireUser();
  const [settings, { data: deals }, proposals, { data: sent }] = await Promise.all([
    getSettings(supabase, user.id),
    supabase
      .from("creators")
      .select("id, handle, display_name, platform, status, expected_value_usd, deal_value_usd, closed_at, lost_reason")
      .in("status", DEAL_STATUSES)
      .limit(5000),
    supabase.from("proposals").select("creator_id, status, amount_usd, sent_at, decided_at").limit(5000),
    supabase.from("contact_events").select("creator_id, occurred_at").eq("type", "sent").order("occurred_at").limit(20000),
  ]);
  const firstSent = new Map<string, string>();
  for (const e of sent ?? []) if (!firstSent.has(e.creator_id)) firstSent.set(e.creator_id, e.occurred_at);
  const rows = (deals ?? []) as (DealRow & { handle: string; display_name: string | null; platform: string })[];
  const goals = { clients: settings.monthly_client_goal ?? 2, revenue: Number(settings.monthly_revenue_goal_usd ?? 1000) };
  const r = revenueReport(
    rows.map((d) => ({ ...d, first_contacted_at: firstSent.get(d.id) ?? null })),
    proposals.error ? [] : (proposals.data ?? []),
    goals,
  );
  const name = (id: string) => {
    const d = rows.find((x) => x.id === id)!;
    return d.platform === "google_maps" ? (d.display_name ?? d.handle) : `@${d.handle}`;
  };
  const t = r.thisMonth;
  const monthName = new Date(`${t.month}-01T00:00:00Z`).toLocaleString("en", { month: "long", timeZone: "UTC" });

  return (
    <>
      <PageHeader title="Revenue" description="Clients won, deal value and open pipeline against your monthly goal." />
      {proposals.error && (
        <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          Proposals and goals need migration 0009 applied; until then proposal figures are empty and goals use the defaults.
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Goal label={`Clients won in ${monthName}`} value={t.clients} goal={t.clientGoal} format={(x) => String(x)} />
        <Goal label={`Revenue in ${monthName}`} value={t.revenue} goal={t.revenueGoal} format={money} />
        <Stat
          label="Weighted open pipeline"
          value={money(r.pipeline.weighted)}
          hint={`${r.pipeline.deals} open deal(s), ${money(r.pipeline.value)} unweighted${r.pipeline.withoutValue ? ` · ${r.pipeline.withoutValue} without a value` : ""}`}
        />
        <Stat
          label="Proposals awaiting an answer"
          value={r.proposals.awaiting}
          hint={`${money(r.proposals.awaitingValue)} · acceptance ${pct(r.proposals.acceptanceRate, 0)} of ${r.proposals.decided} decided`}
        />
        <Stat label="Average deal" value={money(r.averageDeal)} hint="Won deals with a value" />
        <Stat label="Median days to close" value={r.medianDaysToClose ?? "—"} hint="First outreach → won" />
      </div>

      {r.wonWithoutValue.length > 0 && (
        <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          {r.wonWithoutValue.length} won deal(s) have no project value, so they don&apos;t count toward revenue:{" "}
          {r.wonWithoutValue.map((id, i) => (
            <span key={id}>
              {i > 0 && ", "}
              <Link href={`/creators/${id}`} className="underline">
                {name(id)}
              </Link>
            </span>
          ))}
          .
        </p>
      )}

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Last 6 months</CardTitle>
          </CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">Month</th>
                  <th className="py-1 text-right font-medium">Clients won</th>
                  <th className="py-1 text-right font-medium">Revenue</th>
                  <th className="py-1 text-right font-medium">Lost</th>
                </tr>
              </thead>
              <tbody className="divide-y tabular-nums">
                {r.history.map((h) => (
                  <tr key={h.month}>
                    <td className="py-1.5">{new Date(`${h.month}-01T00:00:00Z`).toLocaleString("en", { month: "short", year: "numeric", timeZone: "UTC" })}</td>
                    <td className="py-1.5 text-right">
                      {h.clients}
                      <span className="text-muted-foreground"> / {goals.clients}</span>
                    </td>
                    <td className="py-1.5 text-right">{money(h.revenue)}</td>
                    <td className="py-1.5 text-right">{h.lost}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Why deals were lost</CardTitle>
          </CardHeader>
          <CardContent>
            {r.lostReasons.length ? (
              <ul className="space-y-1 text-sm">
                {r.lostReasons.map(([reason, count]) => (
                  <li key={reason} className="flex justify-between gap-2">
                    <span>{reason}</span>
                    <span className="tabular-nums text-muted-foreground">{count}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>No lost deals yet.</Empty>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">How the weighted pipeline is calculated</CardTitle>
            <CardDescription>Each open deal&apos;s expected value × a rough chance of closing at its stage. A planning aid, not a forecast.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm">
              {Object.entries(STAGE_PROBABILITY).map(([stage, p]) => (
                <li key={stage} className="flex justify-between">
                  <span>{STATUS_LABELS[stage as CreatorStatus]}</span>
                  <span className="tabular-nums text-muted-foreground">{pct(p, 0)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted-foreground">Expected value comes from the lead&apos;s latest proposal, or what you enter on the lead page.</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Monthly goal</CardTitle>
          </CardHeader>
          <CardContent>
            <ActionForm action={saveGoals} className="flex flex-wrap items-end gap-3">
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Clients per month</span>
                <Input name="monthly_client_goal" type="number" min={0} max={100} defaultValue={goals.clients} className="w-28" />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Revenue per month (USD)</span>
                <Input name="monthly_revenue_goal_usd" inputMode="decimal" defaultValue={goals.revenue} className="w-36" />
              </label>
              <SubmitButton size="sm">Save goal</SubmitButton>
            </ActionForm>
          </CardContent>
        </Card>
      </div>
    </>
  );
}

function Goal({ label, value, goal, format }: { label: string; value: number; goal: number; format: (n: number) => string }) {
  const share = goal > 0 ? Math.min(1, value / goal) : 1;
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">
        {format(value)} <span className="text-base font-normal text-muted-foreground">/ {format(goal)}</span>
      </div>
      <div className="mt-2 h-1.5 rounded-full bg-muted">
        <div className={share >= 1 ? "h-1.5 rounded-full bg-emerald-600" : "h-1.5 rounded-full bg-primary"} style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  );
}
