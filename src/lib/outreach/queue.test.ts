import { describe, expect, it } from "vitest";
import { buildSendQueue, pickLeads, shouldRevise, type QueueRow } from "./queue";

const today = "2026-12-26";
const row = (id: string, over: Partial<QueueRow> = {}, lead: Partial<QueueRow["creators"]> = {}): QueueRow => ({
  id,
  creator_id: `c-${id}`,
  batch_id: `b-${id}`,
  channel: "email",
  kind: "initial",
  subject: "Bookings",
  body: "Hi",
  created_at: "2026-12-25T00:00:00Z",
  meta: null,
  creators: {
    handle: id, display_name: `Biz ${id}`, platform: "google_maps", business_email: `${id}@x.co`, status: "ready_for_review",
    score: 60, country: "US", niche: null, address: null, follow_up_at: null, last_contacted_at: null, ...lead,
  },
  ...over,
});
const review = (verdict: "ok" | "needs_changes", followUp: string | null = null) => ({
  review: {
    verdict, summary: "s", reviewed_at: "", model: "m",
    problems: verdict === "ok" ? [] : [{ field: "email_body" as const, issue: "bad claim" }],
    checked: { subject: "Bookings", body: "Hi", follow_up: followUp },
  },
});

describe("send queue", () => {
  it("puts AI-passed drafts first, then by score", () => {
    const q = buildSendQueue([row("flagged", { meta: review("needs_changes") }, { score: 99 }), row("low", { meta: review("ok") }), row("high", { meta: review("ok") }, { score: 80 })], today);
    expect(q.map((i) => i.id)).toEqual(["high", "low", "flagged"]);
    expect(q[2].problems).toEqual(["bad claim"]);
  });
  it("offers one email per lead, and none without an address, by DM, or being rewritten", () => {
    const q = buildSendQueue(
      [
        row("old", { creator_id: "c", created_at: "2026-12-01T00:00:00Z" }),
        row("new", { creator_id: "c" }),
        row("noemail", {}, { business_email: null }),
        row("dm", { channel: "instagram_dm" }),
        row("busy"),
      ],
      today,
      new Set(["c-busy"]),
    );
    expect(q.map((i) => i.id)).toEqual(["new"]);
  });
  it("includes a follow-up only when it is due and the lead hasn't moved on", () => {
    const f = (id: string, lead: Partial<QueueRow["creators"]>) => row(id, { kind: "follow_up", subject: null }, { status: "contacted", ...lead });
    const q = buildSendQueue([f("due", { follow_up_at: today }), f("later", { follow_up_at: "2026-12-30" }), f("replied", { status: "replied", follow_up_at: today }), f("unsent", { status: "ready_for_review" })], today);
    expect(q.map((i) => i.id)).toEqual(["due"]);
  });
  it("marks a draft edited after its check", () => {
    expect(buildSendQueue([row("a", { body: "Changed", meta: review("ok") })], today)[0].review).toBe("edited");
  });
});

describe("choosing leads to draft", () => {
  it("takes good matches first, then lower scores and unknown countries, never a known other country", () => {
    const l = (id: string, score: number | null, country: string | null) => ({ id, score, country });
    const picked = pickLeads([l("unknown-high", 70, null), l("low", 40, "AU"), l("elsewhere", 90, "ES"), l("good", 58, "US"), l("unscored", null, "US")], 55, ["US", "AU"]);
    expect(picked.map((p) => p.id)).toEqual(["good", "unknown-high", "low", "unscored"]);
  });
});

describe("automatic rewrite", () => {
  const same = [{ body: "x", generated_body: "x" }];
  const auto = { engine: "ai", options: { auto: true } };
  it("rewrites a flagged automatic draft once", () => {
    expect(shouldRevise(auto, "needs_changes", same)).toBe(true);
    expect(shouldRevise({ engine: "ai", options: { auto: true, revised: true } }, "needs_changes", same)).toBe(false);
    expect(shouldRevise(auto, "ok", same)).toBe(false);
  });
  it("never replaces an edited or hand-requested draft", () => {
    expect(shouldRevise(auto, "needs_changes", [{ body: "mine", generated_body: "x" }])).toBe(false);
    expect(shouldRevise({ engine: "ai", options: {} }, "needs_changes", same)).toBe(false);
  });
});
