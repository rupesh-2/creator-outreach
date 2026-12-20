import { describe, expect, it } from "vitest";
import { resolveScoringConfig } from "./config";
import { opportunityPriority, prospectScore, scoreOpportunity } from "./opportunity";

const factor = (b: ReturnType<typeof scoreOpportunity>, key: string) => b.factors.find((f) => f.key === key)!;
const signals = (b: ReturnType<typeof scoreOpportunity>) => b.factors.flatMap((f) => f.evidence.map((e) => e.signal));

describe("scoreOpportunity (v2 weights)", () => {
  it("uses the brief's seven factors in weight order", () => {
    const b = scoreOpportunity({});
    expect(b.version).toBe(2);
    expect(b.factors.map((f) => [f.key, f.max])).toEqual([
      ["software_interest", 20], ["operations", 20], ["business", 15], ["digital_product", 15],
      ["workflows", 10], ["demand", 10], ["collaboration", 10],
    ]);
  });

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
    expect(factor(b, "operations").points).toBe(10); // DM to book: 10 of 20
    expect(factor(b, "business").points).toBe(15); // coaching + store link, capped at the weight
    expect(factor(b, "software_interest").points).toBe(0); // never inferred
    expect(factor(b, "digital_product").points).toBe(8);
    expect(factor(b, "workflows").points).toBe(5);
    expect(factor(b, "demand").points).toBe(4); // engaged audience of real size
    expect(factor(b, "collaboration").points).toBe(3);
    expect(b.total).toBe(45);
  });

  it("gives no demand points for follower count alone", () => {
    expect(factor(scoreOpportunity({ followers: 500_000, engagementRate: 0.005 }), "demand").points).toBe(0);
  });

  it("counts one phrase once, for the higher-weighted factor", () => {
    const b = scoreOpportunity({ bio: "Monthly membership $50" });
    expect(factor(b, "digital_product").evidence.map((e) => e.signal)).toEqual(["paid community/membership"]);
    expect(factor(b, "workflows").points).toBe(0); // "monthly membership" overlaps the words already credited
    expect(factor(b, "business").evidence.map((e) => e.signal)).toEqual(["states pricing"]);
  });

  it("counts one link once", () => {
    const b = scoreOpportunity({ externalUrl: "https://calendly.com/x" });
    expect(signals(b)).toEqual(["booking platform"]);
  });

  it("labels self-statements confirmed and inferred patterns observed", () => {
    const b = scoreOpportunity({ bio: "Looking for a developer. Pay via Venmo.", externalUrl: "https://forms.gle/abc" });
    expect(factor(b, "software_interest").evidence[0].category).toBe("confirmed");
    expect(factor(b, "operations").evidence.every((e) => e.category === "observed")).toBe(true);
  });

  it("awards software interest only for the lead's own words", () => {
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

  it("ignores everyday phrases that merely contain a keyword", () => {
    expect(scoreOpportunity({ captions: [{ text: "Of course I trained legs today, of course! Monthly favourites, my clients rock, interest rates" }] }).total).toBe(0);
  });

  it("never awards points for hypotheses, and lists them separately", () => {
    const b = scoreOpportunity({
      facts: [{ factor: "operations", category: "hypothesis", excerpt: "might struggle with scheduling", signal: "guess" }],
      manual: [{ factor: "operations", category: "hypothesis", signal: null, excerpt: "probably books by phone" }],
    });
    expect(b.total).toBe(0);
    expect(b.hypotheses).toHaveLength(2);
  });

  it("scores recorded evidence: confirmed 60%, observed 30% of the factor", () => {
    const b = scoreOpportunity({
      manual: [
        { factor: "software_interest", category: "confirmed", signal: "said on a call", excerpt: "Wants a booking app" },
        { factor: "operations", category: "observed", signal: null, excerpt: "Replies to bookings by hand" },
        { factor: "nonsense", category: "confirmed", signal: null, excerpt: "ignored" },
      ],
    });
    expect(factor(b, "software_interest").points).toBe(12);
    expect(factor(b, "operations").points).toBe(6);
    expect(factor(b, "software_interest").evidence[0].source).toBe("manual");
    expect(b.total).toBe(18);
  });

  it("applies manual adjustments within 0–100", () => {
    expect(scoreOpportunity({ adjustment: 15 }).total).toBe(15);
    expect(scoreOpportunity({ adjustment: -50 }).total).toBe(0);
  });

  it("applies configured weights and thresholds", () => {
    const config = resolveScoringConfig({ opportunity: { operations: 40, collaboration: 0 }, thresholds: { high: 60, promising: 40, research: 20 } });
    const b = scoreOpportunity({ bio: "DM me to book", businessEmail: "a@b.co", config });
    expect(factor(b, "operations").max).toBe(40);
    expect(factor(b, "operations").points).toBe(20); // half of the factor, at the new weight
    expect(factor(b, "collaboration").explanation).toMatch(/Weight set to 0/);
    // 20 of (100 - 10 + 20) possible
    expect(b.total).toBe(18);
    expect(b.priority).toBe("low");
    expect(opportunityPriority(25, config.thresholds)).toBe("research");
  });

  it("is deterministic", () => {
    const input = { bio: "DM to book • online coaching • waitlist open", followers: 12_000 };
    expect(scoreOpportunity(input)).toEqual(scoreOpportunity(input));
  });
});

describe("scoreOpportunity with a Google Maps listing", () => {
  const now = new Date("2026-12-20T00:00:00Z");

  it("an appointment business with no website is a strong lead", () => {
    const b = scoreOpportunity({ listing: { category: "Dentist", reviewCount: 150, hasWebsite: false, websiteFailed: false, bookingLinks: [], now } });
    expect(signals(b)).toEqual(expect.arrayContaining(["established local business", "no website", "appointment-based business", "no online booking", "steady customer demand"]));
    expect(b.total).toBeGreaterThanOrEqual(50);
  });

  it("flags an outdated, insecure site without online booking", () => {
    const b = scoreOpportunity({
      pages: [{ url: "http://smile.com/", text: "Call us to schedule. © 2019 Smile Dental", links: ["http://smile.com/contact"] }],
      listing: { category: "Dentist", reviewCount: 40, hasWebsite: true, websiteFailed: false, bookingLinks: [], now },
    });
    expect(signals(b)).toEqual(expect.arrayContaining(["site not secure (no HTTPS)", "outdated website", "no online booking"]));
    expect(signals(b)).not.toContain("no website");
  });

  it("does not claim missing booking when the site books online, or when the site was never read", () => {
    const booked = scoreOpportunity({
      pages: [{ url: "https://smile.com/", text: "© 2026", links: ["https://smile.janeapp.com/"] }],
      listing: { category: "Physiotherapist", reviewCount: 40, hasWebsite: true, websiteFailed: false, bookingLinks: [], now },
    });
    expect(signals(booked)).not.toContain("no online booking");
    expect(signals(booked)).not.toContain("outdated website");
    const unread = scoreOpportunity({ listing: { category: "Dentist", reviewCount: 40, hasWebsite: true, websiteFailed: false, bookingLinks: [], now } });
    expect(signals(unread)).not.toContain("no online booking");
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
