import { describe, expect, it } from "vitest";
import { buildReviewPrompt, combineReview, reviewState, type StoredReview } from "./review";

const ok = { verdict: "ok" as const, summary: "Reads well and every claim is in the evidence.", problems: [] };

describe("combineReview", () => {
  it("keeps an ok verdict when no rule fired", () => {
    expect(combineReview(ok, [])).toEqual(ok);
  });

  it("turns ok into needs_changes when a hard rule fired on the email", () => {
    const r = combineReview(ok, [{ field: "email_body", issue: "Mentions money although budget is off." }]);
    expect(r.verdict).toBe("needs_changes");
    expect(r.problems).toEqual([{ field: "email_body", issue: "Mentions money although budget is off." }]);
  });

  it("maps the observation to the email body and ignores DM and channel issues", () => {
    const r = combineReview(ok, [
      { field: "observation", issue: "Observation is not grounded in collected evidence." },
      { field: "instagram_dm", issue: "Too long (500/450 chars)." },
      { field: "recommended_channel", issue: "tiktok_dm is not available for this creator." },
    ]);
    expect(r.problems).toEqual([{ field: "email_body", issue: "Observation is not grounded in collected evidence." }]);
  });

  it("does not repeat an issue the AI already reported", () => {
    const issue = "Mentions money although budget is off.";
    const r = combineReview({ verdict: "needs_changes", summary: "Remove the price.", problems: [{ field: "email_body", issue }] }, [{ field: "email_body", issue }]);
    expect(r.problems).toHaveLength(1);
    expect(r.summary).toBe("Remove the price.");
  });
});

describe("reviewState", () => {
  const stored: StoredReview = { ...ok, reviewed_at: "2026-12-24T10:00:00Z", model: "m", checked: { subject: "Hi", body: "Body", follow_up: "Later" } };

  it("is pending before any review", () => {
    expect(reviewState(undefined, { subject: "Hi", body: "Body", followUp: null })).toBe("pending");
  });

  it("returns the verdict while the text is unchanged", () => {
    expect(reviewState(stored, { subject: "Hi", body: "Body", followUp: "Later" })).toBe("ok");
  });

  it("is edited once the subject, body or follow-up changes", () => {
    expect(reviewState(stored, { subject: "Hello", body: "Body", followUp: "Later" })).toBe("edited");
    expect(reviewState(stored, { subject: "Hi", body: "Body!", followUp: "Later" })).toBe("edited");
    expect(reviewState(stored, { subject: "Hi", body: "Body", followUp: "Soon" })).toBe("edited");
  });
});

describe("buildReviewPrompt", () => {
  it("includes the evidence, sender, budget rule and both messages", () => {
    const p = buildReviewPrompt({
      recipient: 'local business "Waves Barbershop"',
      evidence: [{ id: "E1", kind: "website", text: "Site has no online booking" } as never],
      senderName: "Rupesh",
      senderBio: "Software engineer",
      includeBudget: false,
      subject: "Online booking",
      body: "Hi there",
      followUp: "Just checking in",
    });
    expect(p).toContain("[E1] (website) Site has no online booking");
    expect(p).toContain("SENDER: Rupesh — Software engineer");
    expect(p).toContain("BUDGET_ALLOWED: no");
    expect(p).toContain("EMAIL BODY:\nHi there");
    expect(p).toContain("FOLLOW-UP:\nJust checking in");
  });
});
