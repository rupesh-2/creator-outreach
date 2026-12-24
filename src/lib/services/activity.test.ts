import { describe, expect, it } from "vitest";
import { buildActivity, countStep, itemState, type JobRow, type LeadInfo } from "./activity";

let seq = 0;
const job = (j: Partial<JobRow> & Pick<JobRow, "type">): JobRow => ({
  id: `j${++seq}`,
  status: "done",
  payload: {},
  result: null,
  attempts: 1,
  max_attempts: 3,
  run_after: "2026-12-21T10:00:00Z",
  last_error: null,
  created_at: "2026-12-21T10:00:00Z",
  updated_at: "2026-12-21T10:00:00Z",
  ...j,
});
const lead = (id: string, o: Partial<LeadInfo> = {}): LeadInfo => ({
  id,
  handle: id,
  display_name: `Shop ${id}`,
  platform: "google_maps",
  status: "ready_for_review",
  business_email: `${id}@shop.com`,
  opportunity_score: 70,
  opportunity_priority: "promising",
  score: 60,
  priority: "medium",
  ...o,
});

describe("itemState", () => {
  it("treats expected failures as skipped, real ones as failed", () => {
    expect(itemState({ status: "failed", last_error: "No way to contact this lead yet: add a business email first." })).toBe("skipped");
    expect(itemState({ status: "failed", last_error: "Cancelled by you" })).toBe("skipped");
    expect(itemState({ status: "failed", last_error: "Skipped: outside target countries" })).toBe("skipped");
    expect(itemState({ status: "failed", last_error: "OpenRouter 500" })).toBe("failed");
  });
});

describe("countStep", () => {
  it("counts done, waiting, failed and explains skips", () => {
    const s = countStep("Draft messages", "drafted", [
      { state: "done" },
      { state: "queued" },
      { state: "skipped", note: "No way to contact this lead yet" },
      { state: "skipped", note: "No way to contact this lead yet" },
    ]);
    expect(s.detail).toBe("1/2 drafted · 1 waiting · 2 skipped (no email)");
    expect(s.state).toBe("waiting");
  });
});

describe("buildActivity", () => {
  it("builds one Google Maps run with its follow-up work, and keeps skips out of failures", () => {
    const maps = job({ type: "apify_maps", payload: { search: "barber", location: "Brisbane" }, result: { ids: ["a", "b"], inserted: 2, updated: 0 } });
    const jobs = [
      job({ type: "fetch_web", payload: { creatorId: "a", parentId: maps.id } }),
      job({ type: "fetch_web", payload: { creatorId: "b", parentId: maps.id } }),
      job({ type: "outreach", payload: { creatorId: "a" } }),
      job({ type: "outreach", status: "failed", last_error: "No way to contact this lead yet", payload: { creatorId: "b" } }),
      maps,
    ];
    const { runs, totals } = buildActivity(jobs, [lead("a"), lead("b", { business_email: null })]);
    const run = runs.find((r) => r.kind === "maps")!;
    expect(run.title).toBe("Google Maps: barber");
    expect(run.subtitle).toBe("Brisbane");
    expect(run.state).toBe("done");
    expect(run.steps.map((s) => s.label)).toEqual(["Find businesses on Google Maps", "Research websites", "Draft messages"]);
    expect(run.steps[2].detail).toBe("1/1 drafted · 1 skipped (no email)");
    expect(run.retryIds).toEqual([]);
    expect(totals.failed).toBe(0);
    expect(totals.skipped).toBe(1);
    expect(run.next).toContain("1 draft waiting for your approval");
    expect(run.next).toContain("1 without an email");
  });

  it("groups background jobs by kind and day instead of one card each", () => {
    const jobs = [
      job({ type: "send_email", payload: { creatorId: "a" }, created_at: "2026-12-24T09:00:00Z" }),
      job({ type: "send_email", payload: { creatorId: "b" }, created_at: "2026-12-24T08:00:00Z" }),
      job({ type: "send_email", payload: { creatorId: "c" }, created_at: "2026-12-23T08:00:00Z" }),
      job({ type: "analyze", status: "failed", last_error: "OpenRouter 500", payload: { creatorId: "a" }, created_at: "2026-12-24T07:00:00Z" }),
    ];
    const { runs } = buildActivity(jobs, [lead("a"), lead("b"), lead("c")]);
    expect(runs.map((r) => r.title)).toEqual(["2 emails sent", "AI analysis: 1 lead", "1 email sent"]);
    const analysis = runs[1];
    expect(analysis.state).toBe("failed");
    expect(analysis.retryIds).toHaveLength(1);
    expect(analysis.leads[0].analysis).toBe("failed");
  });

  it("shows a run that is still scraping as in progress with its pending jobs", () => {
    const maps = job({ type: "apify_maps", status: "queued", payload: { search: "painter", location: "Austin", runId: "r1", polls: 2 } });
    const { runs, totals } = buildActivity([maps], []);
    expect(runs[0].state).toBe("waiting");
    expect(runs[0].steps[0].detail).toContain("checked 2×");
    expect(runs[0].pendingIds).toEqual([maps.id]);
    expect(totals.waitingOnApify).toBe(1);
  });
});
