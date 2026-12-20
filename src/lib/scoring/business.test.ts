import { describe, expect, it } from "vitest";
import { scoreBusiness } from "./business";
import { scoreOpportunity } from "./opportunity";

const base = { review_count: 350, rating: 4.7, business_email: "a@b.com", phone: "555", external_url: "https://x.com", permanently_closed: false };

describe("scoreBusiness", () => {
  it("rates an established, reachable business highly", () => {
    const b = scoreBusiness(base);
    expect(b.total).toBe(100);
    expect(b.priority).toBe("high");
  });

  it("drops to zero for a closed business and warns when there is no email", () => {
    expect(scoreBusiness({ ...base, permanently_closed: true }).total).toBe(0);
    const noEmail = scoreBusiness({ ...base, business_email: null });
    expect(noEmail.total).toBe(80);
    expect(noEmail.warnings.join(" ")).toMatch(/No public email/);
  });

  it("gives nothing for unknown review data", () => {
    const b = scoreBusiness({ ...base, review_count: null, rating: null });
    expect(b.components.find((c) => c.key === "established")!.confidence).toBe("insufficient_data");
  });
});

describe("scoreOpportunity with a Google Maps listing", () => {
  const now = new Date("2026-12-20T00:00:00Z");
  const signals = (b: ReturnType<typeof scoreOpportunity>) => b.factors.flatMap((f) => f.evidence.map((e) => e.signal));

  it("an appointment business with no website is a strong lead", () => {
    const b = scoreOpportunity({ listing: { category: "Dentist", reviewCount: 150, hasWebsite: false, websiteFailed: false, bookingLinks: [], now } });
    expect(signals(b)).toEqual(expect.arrayContaining(["established local business", "no website", "appointment-based business", "no online booking"]));
    expect(b.total).toBeGreaterThanOrEqual(55);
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

  it("leaves creators unchanged (no listing, no listing signals)", () => {
    expect(scoreOpportunity({ bio: "fitness" }).total).toBe(0);
  });
});
