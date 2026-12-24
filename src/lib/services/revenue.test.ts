import { describe, expect, it } from "vitest";
import { revenueReport, type DealRow, type ProposalRow } from "./revenue";

const now = new Date("2026-12-20T12:00:00Z");
const deal = (over: Partial<DealRow>): DealRow => ({
  id: Math.random().toString(36).slice(2),
  status: "won",
  expected_value_usd: null,
  deal_value_usd: null,
  closed_at: null,
  lost_reason: null,
  ...over,
});
const goals = { clients: 2, revenue: 1000 };

describe("revenueReport", () => {
  it("counts this month's clients and revenue against the goal (numeric strings from Postgres too)", () => {
    const r = revenueReport(
      [
        deal({ deal_value_usd: "800.00", closed_at: "2026-12-03T10:00:00Z", first_contacted_at: "2026-11-23T10:00:00Z" }),
        deal({ deal_value_usd: 600, closed_at: "2026-11-15T10:00:00Z", first_contacted_at: "2026-11-01T10:00:00Z" }),
      ],
      [],
      goals,
      now,
    );
    expect(r.thisMonth).toMatchObject({ month: "2026-12", clients: 1, revenue: 800, clientsToGo: 1 });
    expect(r.history.map((h) => h.month)).toEqual(["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(r.history.at(-2)).toMatchObject({ clients: 1, revenue: 600 });
    expect(r.averageDeal).toBe(700);
    expect(r.medianDaysToClose).toBe(12); // median of 10 and 14 days
  });

  it("weights open deals by stage and flags deals without values", () => {
    const r = revenueReport(
      [
        deal({ status: "proposal_sent", expected_value_usd: 1000 }),
        deal({ status: "negotiation", expected_value_usd: "500" }),
        deal({ status: "interested", expected_value_usd: null }),
        deal({ status: "replied", expected_value_usd: 9999 }), // not a deal stage yet
      ],
      [],
      goals,
      now,
    );
    expect(r.pipeline).toEqual({ deals: 3, value: 1500, weighted: 850, withoutValue: 1 });
  });

  it("reports proposal acceptance, won deals missing a value, and lost reasons", () => {
    const won = deal({ closed_at: "2026-12-01T00:00:00Z" });
    const proposals: ProposalRow[] = [
      { creator_id: "a", status: "accepted", amount_usd: "900", sent_at: "x", decided_at: "y" },
      { creator_id: "b", status: "declined", amount_usd: 700, sent_at: "x", decided_at: "y" },
      { creator_id: "c", status: "declined", amount_usd: 700, sent_at: "x", decided_at: "y" },
      { creator_id: "d", status: "sent", amount_usd: 1200, sent_at: "x", decided_at: null },
      { creator_id: "e", status: "draft", amount_usd: 50, sent_at: null, decided_at: null },
    ];
    const r = revenueReport(
      [
        won,
        deal({ status: "lost", lost_reason: "No budget", closed_at: "2026-12-02T00:00:00Z" }),
        deal({ status: "lost", lost_reason: "No budget" }),
        deal({ status: "lost", lost_reason: "  " }),
      ],
      proposals,
      goals,
      now,
    );
    expect(r.proposals).toEqual({ awaiting: 1, awaitingValue: 1200, acceptanceRate: 1 / 3, decided: 3 });
    expect(r.wonWithoutValue).toEqual([won.id]);
    expect(r.thisMonth.revenue).toBe(0);
    expect(r.lostReasons).toEqual([
      ["No budget", 2],
      ["No reason recorded", 1],
    ]);
    expect(r.history.at(-1)!.lost).toBe(1);
  });

  it("handles no data", () => {
    const r = revenueReport([], [], goals, now);
    expect(r.averageDeal).toBeNull();
    expect(r.medianDaysToClose).toBeNull();
    expect(r.proposals.acceptanceRate).toBeNull();
    expect(r.thisMonth.clientsToGo).toBe(2);
  });
});
