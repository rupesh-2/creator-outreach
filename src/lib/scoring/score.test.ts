import { describe, expect, it } from "vitest";
import { aggregate, median } from "./metrics";
import { resolveScoringConfig } from "./config";
import { nicheMatches, priorityFor, scoreBusiness, scoreCreator } from "./score";

const now = new Date("2026-11-17T00:00:00Z");
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();

function posts(n: number, views: number, likes: number, comments: number, spacing = 2) {
  return Array.from({ length: n }, (_, k) => ({
    posted_at: daysAgo(k * spacing + 1),
    views: views + k * 1000 * (k % 2 ? 1 : -1) + k * 337,
    likes,
    comments,
  }));
}

const cfg = { target_niches: ["fitness", "meal prep"], min_followers: 10_000, max_followers: 100_000, now };

describe("metrics", () => {
  it("median handles even/odd", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it("aggregates views, engagement and cadence", () => {
    const m = aggregate(posts(12, 20_000, 1200, 80), 40_000, now);
    expect(m.sample_size).toBe(12);
    expect(m.posts_last_30d).toBe(12);
    expect(m.engagement_rate).toBeGreaterThan(0.05);
    expect(m.engagement_estimated).toBe(false);
  });

  it("falls back to per-follower engagement when no views", () => {
    const m = aggregate([{ posted_at: daysAgo(1), views: null, likes: 500, comments: 20 }], 20_000, now);
    expect(m.engagement_estimated).toBe(true);
    expect(m.engagement_rate).toBeCloseTo(0.026, 3);
  });
});

const lead = {
  followers: 35_000,
  following: 400,
  bio: "Certified nutrition coach. Meal prep for busy people 🍱 | business: hi@x.com",
  niche: "fitness meal prep",
  display_name: "Sam Preps",
  business_email: "hi@x.com",
  external_url: "https://sampreps.com",
  captions: ["5 high protein lunches"],
  metrics: aggregate(posts(14, 30_000, 2400, 150), 35_000, now),
  monetization: { share: 1, signals: ["offers coaching/services", "online store / checkout"] },
};
const comp = (b: ReturnType<typeof scoreCreator>, key: string) => b.components.find((c) => c.key === key)!;

describe("scoreCreator (v2 weights)", () => {
  it("uses the eight brief factors with weights summing to 100", () => {
    const s = scoreCreator(lead, cfg);
    expect(s.version).toBe(2);
    expect(s.components.map((c) => [c.key, c.max])).toEqual([
      ["credibility", 20], ["relevance", 15], ["engagement", 15], ["consistency", 10],
      ["monetization", 15], ["presence", 10], ["size", 5], ["contact", 10],
    ]);
    expect(s.total).toBeGreaterThanOrEqual(85);
    expect(s.priority).toBe("high");
  });

  it("gets monetization only from the opportunity evidence", () => {
    const s = scoreCreator({ ...lead, monetization: undefined }, cfg);
    expect(comp(s, "monetization").points).toBe(0);
    expect(comp(s, "monetization").reason).toMatch(/No evidence/);
  });

  it("does not reward follower count alone", () => {
    const s = scoreCreator(
      { followers: 90_000, following: 85_000, bio: "", niche: null, business_email: null, external_url: null, captions: [], metrics: aggregate(posts(6, 800, 10, 1, 9), 90_000, now) },
      cfg,
    );
    expect(s.priority).toBe("low");
    expect(comp(s, "size").points).toBe(5);
    expect(comp(s, "credibility").points).toBe(0);
    expect(comp(s, "credibility").reason).toMatch(/not proof/);
  });

  it("labels missing data as insufficient rather than guessing", () => {
    const s = scoreCreator(
      { followers: null, following: null, bio: null, niche: null, business_email: null, external_url: null, captions: [], metrics: aggregate([], null, now) },
      cfg,
    );
    expect(s.warnings.length).toBeGreaterThanOrEqual(3);
    expect(comp(s, "engagement").confidence).toBe("insufficient_data");
    expect(s.total).toBe(0);
  });

  it("treats a creator who stopped posting as inactive", () => {
    const old = posts(8, 20_000, 1000, 50).map((p, k) => ({ ...p, posted_at: daysAgo(60 + k) }));
    const s = scoreCreator({ ...lead, metrics: aggregate(old, 30_000, now) }, cfg);
    expect(comp(s, "consistency").points).toBe(0);
  });

  it("does not count a link hub as an own website", () => {
    const s = scoreCreator({ ...lead, business_email: null, external_url: "https://linktr.ee/sam" }, cfg);
    expect(comp(s, "contact").points).toBe(0);
    expect(comp(s, "presence").reason).toMatch(/link in bio/);
  });

  it("applies configured weights and keeps the total on 0–100", () => {
    const scoring = resolveScoringConfig({ quality: { credibility: 40, size: 0 } });
    const s = scoreCreator(lead, { ...cfg, scoring });
    expect(comp(s, "credibility").max).toBe(40);
    expect(comp(s, "size").applicable).toBe(false);
    expect(s.total).toBeLessThanOrEqual(100);
  });

  it("adds recorded evidence to subjective factors only, never hypotheses", () => {
    const base = { ...lead, business_email: null, external_url: null };
    const before = comp(scoreCreator(base, cfg), "contact").points;
    const s = scoreCreator(
      {
        ...base,
        manual: [
          { factor: "contact", category: "confirmed", excerpt: "Owner gave me their direct email on a call" },
          { factor: "engagement", category: "confirmed", excerpt: "Looks engaged" },
          { factor: "credibility", category: "hypothesis", excerpt: "Probably runs a team" },
        ],
      },
      cfg,
    );
    expect(comp(s, "contact").points).toBeGreaterThan(before);
    expect(comp(s, "contact").evidence).toHaveLength(1);
    expect(comp(s, "engagement").evidence).toBeUndefined();
    expect(comp(s, "credibility").evidence).toBeUndefined();
  });
});

describe("scoreBusiness (Google Maps listings)", () => {
  const biz = { niche: "Dentist", review_count: 350, rating: 4.7, business_email: "a@b.com", phone: "555", external_url: "https://smile.com", permanently_closed: false };
  const bcfg = { target_niches: ["dentist"] };

  it("scores only the factors that apply to a listing", () => {
    const b = scoreBusiness(biz, bcfg);
    expect(b.components.filter((c) => c.applicable === false).map((c) => c.key)).toEqual(["engagement", "consistency", "size"]);
    expect(b.total).toBe(100);
    expect(b.priority).toBe("high");
  });

  it("drops to zero when closed and warns when there's no email", () => {
    expect(scoreBusiness({ ...biz, permanently_closed: true }, bcfg).total).toBe(0);
    const noEmail = scoreBusiness({ ...biz, business_email: null }, bcfg);
    expect(noEmail.total).toBeLessThan(100);
    expect(noEmail.warnings.join(" ")).toMatch(/No public email/);
  });

  it("marks unknown review data as insufficient", () => {
    const b = scoreBusiness({ ...biz, review_count: null, rating: null }, bcfg);
    expect(b.components.find((c) => c.key === "credibility")!.confidence).toBe("insufficient_data");
  });
});

describe("helpers", () => {
  it("priority thresholds", () => {
    expect(priorityFor(70)).toBe("high");
    expect(priorityFor(69)).toBe("medium");
    expect(priorityFor(55)).toBe("medium");
    expect(priorityFor(54)).toBe("low");
  });
  it("niche matching is word-bounded", () => {
    expect(nicheMatches("I love fitness", ["fit"])).toEqual(["fit"]);
    expect(nicheMatches("outfit ideas", ["fit"])).toEqual([]);
  });
});
