import { describe, expect, it } from "vitest";
import { opportunityPriority, prospectScore, scoreOpportunity } from "./opportunity";

const factor = (b: ReturnType<typeof scoreOpportunity>, key: string) => b.factors.find((f) => f.key === key)!;

describe("scoreOpportunity", () => {
  it("gives zero with no evidence — never from niche alone", () => {
    const b = scoreOpportunity({ bio: "fitness | gym | protein | tattoo studio vibes | coffee" });
    expect(b.total).toBe(0);
    expect(b.factors.every((f) => f.points === 0 && f.explanation.startsWith("No evidence"))).toBe(true);
  });

  it("scores a coach who takes bookings by DM and sells programs", () => {
    const b = scoreOpportunity({
      bio: "Online coaching for busy moms 💪 DM me to book | 12-week program | Monthly check-ins",
      externalUrl: "https://stan.store/coachjess",
      businessEmail: "jess@coach.com",
      followers: 30_000,
      engagementRate: 0.05,
    });
    expect(factor(b, "business").points).toBe(20); // coaching (10) + store link (10)
    expect(factor(b, "operations").points).toBe(10); // DM to book
    expect(factor(b, "software_interest").points).toBe(0); // never inferred
    expect(factor(b, "digital_product").points).toBeGreaterThan(0);
    expect(factor(b, "workflows").points).toBeGreaterThan(0);
    expect(factor(b, "audience").points).toBe(8); // 25k+ (6) + engagement (2)
    expect(factor(b, "collaboration").points).toBe(2);
    expect(b.total).toBe(b.factors.reduce((a, f) => a + f.points, 0));
  });

  it("caps each factor at its max and cites every point", () => {
    const b = scoreOpportunity({
      bio: "Studio owner. Online coaching. Shop now. Prices from $80. Book a session.",
      externalUrl: "https://calendly.com/x",
    });
    const biz = factor(b, "business");
    expect(biz.points).toBe(20);
    expect(biz.evidence.length).toBeGreaterThan(1);
    expect(biz.evidence.every((e) => e.excerpt && e.signal)).toBe(true);
  });

  it("awards software interest only for the creator's own words", () => {
    expect(factor(scoreOpportunity({ bio: "Looking for a developer to build my fitness app" }), "software_interest").points).toBe(20);
    expect(factor(scoreOpportunity({ captions: [{ text: "Our app is coming soon! Join the beta testers list" }] }), "software_interest").points).toBe(20);
  });

  it("reads link-in-bio pages: booking tools and forms are observed evidence", () => {
    const b = scoreOpportunity({
      pages: [{ url: "https://linktr.ee/ink", text: "Tattoo bookings", links: ["https://forms.gle/abc", "https://www.vagaro.com/inkstudio"] }],
    });
    expect(factor(b, "operations").evidence.some((e) => e.signal === "manual intake form" && e.category === "observed")).toBe(true);
    expect(factor(b, "business").evidence.some((e) => e.signal === "booking platform")).toBe(true);
  });

  it("never awards points for hypotheses, and applies manual adjustments within 0–100", () => {
    const b = scoreOpportunity({ facts: [{ factor: "operations", category: "hypothesis", excerpt: "might struggle with scheduling", signal: "guess" }] });
    expect(b.total).toBe(0);
    expect(scoreOpportunity({ adjustment: 15 }).total).toBe(15);
    expect(scoreOpportunity({ adjustment: -50 }).total).toBe(0);
  });

  it("ignores everyday phrases that merely contain a keyword", () => {
    expect(scoreOpportunity({ captions: [{ text: "Of course I trained legs today, of course!" }] }).total).toBe(0);
  });

  it("is deterministic", () => {
    const input = { bio: "DM to book • online coaching • waitlist open", followers: 12_000 };
    expect(scoreOpportunity(input)).toEqual(scoreOpportunity(input));
  });
});

describe("priority and prospect score", () => {
  it.each([
    [85, "high"],
    [80, "high"],
    [70, "promising"],
    [55, "research"],
    [20, "low"],
  ])("%i → %s", (n, p) => expect(opportunityPriority(n)).toBe(p));

  it("weights opportunity above quality", () => {
    expect(prospectScore(80, 40)).toBeGreaterThan(prospectScore(40, 80)!);
    expect(prospectScore(null, null)).toBeNull();
  });
});
