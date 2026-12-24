/**
 * Revenue and deal reporting, computed from leads and proposals. Pure functions (no database) so they're testable;
 * the Revenue page loads the rows and passes them in.
 */
import type { CreatorStatus, ProposalStatus } from "@/lib/types";

/** Rough chance an open deal at each stage closes. Used only for the weighted pipeline figure, and shown on the page. */
export const STAGE_PROBABILITY: Partial<Record<CreatorStatus, number>> = {
  interested: 0.1,
  discovery_call_scheduled: 0.25,
  proposal_sent: 0.5,
  negotiation: 0.7,
};

export interface DealRow {
  id: string;
  status: CreatorStatus;
  expected_value_usd: number | string | null;
  deal_value_usd: number | string | null;
  closed_at: string | null;
  /** First outreach sent (from contact_events), for time-to-close. */
  first_contacted_at?: string | null;
  lost_reason: string | null;
}

export interface ProposalRow {
  creator_id: string;
  status: ProposalStatus;
  amount_usd: number | string;
  sent_at: string | null;
  decided_at: string | null;
}

export interface Goals {
  clients: number;
  revenue: number;
}

const n = (v: number | string | null | undefined) => (v == null || v === "" ? null : Number(v));
const monthKey = (iso: string) => iso.slice(0, 7);
const DAY = 86_400_000;

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
}

export function revenueReport(deals: DealRow[], proposals: ProposalRow[], goals: Goals, now = new Date()) {
  const thisMonth = now.toISOString().slice(0, 7);
  const won = deals.filter((d) => d.status === "won" && d.closed_at);
  const wonThisMonth = won.filter((d) => monthKey(d.closed_at!) === thisMonth);
  const revenueThisMonth = wonThisMonth.reduce((a, d) => a + (n(d.deal_value_usd) ?? 0), 0);

  // Last 6 months, oldest first.
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + i, 1));
    return d.toISOString().slice(0, 7);
  });
  const history = months.map((m) => {
    const ws = won.filter((d) => monthKey(d.closed_at!) === m);
    const lost = deals.filter((d) => d.status === "lost" && d.closed_at && monthKey(d.closed_at) === m).length;
    return { month: m, clients: ws.length, revenue: ws.reduce((a, d) => a + (n(d.deal_value_usd) ?? 0), 0), lost };
  });

  const open = deals.filter((d) => STAGE_PROBABILITY[d.status] != null);
  const pipelineValue = open.reduce((a, d) => a + (n(d.expected_value_usd) ?? 0), 0);
  const weightedPipeline = open.reduce((a, d) => a + (n(d.expected_value_usd) ?? 0) * STAGE_PROBABILITY[d.status]!, 0);
  const openWithoutValue = open.filter((d) => n(d.expected_value_usd) == null).length;

  const decided = proposals.filter((p) => p.status === "accepted" || p.status === "declined");
  const accepted = decided.filter((p) => p.status === "accepted");
  const awaiting = proposals.filter((p) => p.status === "sent");

  const wonValues = won.map((d) => n(d.deal_value_usd)).filter((v): v is number => v != null);
  const cycle = won
    .filter((d) => d.first_contacted_at)
    .map((d) => (new Date(d.closed_at!).getTime() - new Date(d.first_contacted_at!).getTime()) / DAY)
    .filter((x) => x >= 0);

  const lostReasons = Object.entries(
    deals
      .filter((d) => d.status === "lost")
      .reduce<Record<string, number>>((a, d) => {
        const k = d.lost_reason?.trim() || "No reason recorded";
        return { ...a, [k]: (a[k] ?? 0) + 1 };
      }, {}),
  ).sort((a, b) => b[1] - a[1]);

  return {
    thisMonth: {
      month: thisMonth,
      clients: wonThisMonth.length,
      revenue: revenueThisMonth,
      clientGoal: goals.clients,
      revenueGoal: goals.revenue,
      clientsToGo: Math.max(0, goals.clients - wonThisMonth.length),
    },
    history,
    pipeline: { deals: open.length, value: pipelineValue, weighted: Math.round(weightedPipeline), withoutValue: openWithoutValue },
    proposals: {
      awaiting: awaiting.length,
      awaitingValue: awaiting.reduce((a, p) => a + (n(p.amount_usd) ?? 0), 0),
      acceptanceRate: decided.length ? accepted.length / decided.length : null,
      decided: decided.length,
    },
    averageDeal: wonValues.length ? Math.round(wonValues.reduce((a, b) => a + b, 0) / wonValues.length) : null,
    medianDaysToClose: median(cycle),
    wonWithoutValue: won.filter((d) => n(d.deal_value_usd) == null).map((d) => d.id),
    lostReasons,
  };
}

export type RevenueReport = ReturnType<typeof revenueReport>;
