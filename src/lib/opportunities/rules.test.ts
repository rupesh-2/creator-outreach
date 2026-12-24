import { describe, expect, it } from "vitest";
import { buildTemplateOutreach } from "@/lib/outreach/template";
import { scoreOpportunity } from "@/lib/scoring/opportunity";
import type { Creator } from "@/lib/types";
import { detectOpportunities } from "./rules";

const now = new Date("2026-12-20T00:00:00Z");
const lead = (over: Partial<Creator>) =>
  ({ id: "c1", platform: "instagram", handle: "jess", display_name: "Jess Fit", business_email: "jess@coach.com", status: "qualified", ...over }) as Creator;
const settings = { sender_name: "Rupesh", sender_bio: "I build web apps for small businesses. Based in Nepal." };

describe("detectOpportunities", () => {
  it("finds nothing without evidence, and never from hypotheses", () => {
    expect(detectOpportunities(null)).toEqual([]);
    const b = scoreOpportunity({ bio: "fitness coach", manual: [{ factor: "operations", category: "hypothesis", signal: null, excerpt: "probably books by DM" }] });
    expect(detectOpportunities(b)).toEqual([]);
  });

  it("turns DM bookings into an online-booking idea with its evidence", () => {
    const ideas = detectOpportunities(scoreOpportunity({ bio: "Online coaching • DM me to book • 12-week program" }));
    expect(ideas[0].id).toBe("online_booking");
    expect(ideas[0].strength).toBe("confirmed");
    expect(ideas[0].evidence[0].excerpt).toMatch(/DM me to book/);
    expect(ideas[0].opening).toBe("I noticed you take bookings through DMs.");
    expect(detectOpportunities(scoreOpportunity({ bio: "Email me to book a slot" }))[0]?.opening ?? "").not.toMatch(/DMs/);
    expect(ideas.map((o) => o.id)).toContain("client_portal");
  });

  it("ranks an explicit app/developer request first", () => {
    const ideas = detectOpportunities(scoreOpportunity({ bio: "DM me to book. Looking for a developer to build our app!" }));
    expect(ideas[0].id).toBe("build_their_app");
  });

  it("covers Google Maps listings: no website + no online booking, without pitching scheduling twice", () => {
    const b = scoreOpportunity({ listing: { category: "Dentist", reviewCount: 120, hasWebsite: false, websiteFailed: false, bookingLinks: [], now } });
    const ids = detectOpportunities(b).map((o) => o.id);
    expect(ids).toEqual(expect.arrayContaining(["online_booking", "website_refresh"]));
    expect(ids).not.toContain("appointment_system");
    const booking = detectOpportunities(b).find((o) => o.id === "online_booking")!;
    expect(booking.opening).toBe("I noticed the only way to book with you seems to be by phone.");
  });

  it("quotes the real footer year for an outdated site", () => {
    const b = scoreOpportunity({
      pages: [{ url: "https://smile.com/", text: "© 2019 Smile", links: [] }],
      listing: { category: "Bakery", reviewCount: 30, hasWebsite: true, websiteFailed: false, bookingLinks: [], now },
    });
    expect(detectOpportunities(b).find((o) => o.id === "website_refresh")!.opening).toBe("I noticed your website footer still says © 2019.");
  });

  it("turns your own confirmed notes into an opportunity, with a generic opening you must replace", () => {
    const b = scoreOpportunity({ manual: [{ factor: "operations", category: "confirmed", signal: "call", excerpt: "Spends 5h/week on invoices" }] });
    const [o] = detectOpportunities(b);
    expect(o.id).toBe("from_your_notes");
    expect(o.problem).toMatch(/invoices/);
    expect(o.opening).toBe("");
  });
});

describe("buildTemplateOutreach", () => {
  const ideas = detectOpportunities(scoreOpportunity({ bio: "Online coaching • DM me to book" }));

  it("writes clean, evidence-led drafts within limits", () => {
    const { result, issues } = buildTemplateOutreach({ creator: lead({}), opportunity: ideas[0], settings, proposition: "open", includeBudget: false });
    expect(result.email_body).toMatch(/^Hi Jess,/);
    expect(result.email_body).toContain("I noticed you take bookings through DMs.");
    expect(result.email_body).toContain("I'm Rupesh, a software engineer. I build web apps for small businesses.");
    const dup = buildTemplateOutreach({ creator: lead({}), opportunity: ideas[0], settings: { sender_name: "Rupesh", sender_bio: "Software engineer who builds products with creators." }, proposition: "open", includeBudget: false });
    expect(dup.result.email_body).not.toMatch(/Software engineer who/);
    expect(result.email_body).not.toMatch(/\$/);
    expect(result.instagram_dm.length).toBeLessThanOrEqual(450);
    expect(result.follow_up.length).toBeLessThanOrEqual(300);
    expect(result.email_subject).toBe("Online booking for Jess?");
    expect(result.recommended_channel).toBe("email");
    expect(issues).toEqual([]);
  });

  it("mentions money only when asked, and greets businesses and unnamed creators sensibly", () => {
    const withBudget = buildTemplateOutreach({ creator: lead({}), opportunity: ideas[0], settings, proposition: "mvp", includeBudget: true });
    expect(withBudget.result.email_body).toContain("$500–1,000");
    expect(withBudget.issues).toEqual([]);
    const biz = buildTemplateOutreach({ creator: lead({ platform: "google_maps", display_name: "Smile Dental" }), opportunity: ideas[0], settings, proposition: "open", includeBudget: false });
    expect(biz.result.email_body).toMatch(/^Hi Smile Dental team,/);
    const anon = buildTemplateOutreach({ creator: lead({ display_name: "💪 macros & meals" }), opportunity: ideas[0], settings, proposition: "open", includeBudget: false });
    expect(anon.result.email_body).toMatch(/^Hi there,/);
  });

  it("flags a missing sender name and refuses when there's no way to reach them", () => {
    const { issues } = buildTemplateOutreach({ creator: lead({}), opportunity: ideas[0], settings: { sender_name: "", sender_bio: "" }, proposition: "open", includeBudget: false });
    expect(issues.some((i) => /first name/.test(i.issue))).toBe(true);
    expect(() =>
      buildTemplateOutreach({ creator: lead({ platform: "google_maps", business_email: null }), opportunity: ideas[0], settings, proposition: "open", includeBudget: false }),
    ).toThrow(/No way to contact/);
  });
});

describe("website offers for Google Maps leads", () => {
  const listing = { category: "House cleaning service", reviewCount: 80, hasWebsite: false, websiteFailed: false, bookingLinks: [], now };

  it("leads with a website when there is none", () => {
    expect(detectOpportunities(scoreOpportunity({ listing }))[0].id).toBe("website_refresh");
  });

  it("says a listing links to Facebook instead of claiming it links nowhere", () => {
    const b = scoreOpportunity({ listing: { ...listing, listedWebsite: "https://www.facebook.com/acme" } });
    const ideas = detectOpportunities(b);
    expect(ideas[0].opening).toBe("I noticed your Google listing links to your Facebook page rather than a website of your own.");
    expect(ideas.map((o) => o.id)).not.toContain("online_booking");
  });

  it("only says a site didn't load when that was verified", () => {
    const b = scoreOpportunity({ listing: { ...listing, hasWebsite: true, websiteFailed: true } });
    const site = () => detectOpportunities(b).find((o) => o.id === "website_refresh")!;
    expect(site().opening).toMatch(/didn't load/);
    b.factors.flatMap((f) => f.evidence).find((e) => e.signal === "website down or unreachable")!.excerpt = "The listed website could not be loaded";
    expect(site().opening).toBe("");
  });

  it("offers a free sample homepage", () => {
    const opportunity = detectOpportunities(scoreOpportunity({ listing }))[0];
    const { result, issues } = buildTemplateOutreach({ creator: lead({ platform: "google_maps", display_name: "Acme Cleaning" }), opportunity, settings, proposition: "open", includeBudget: false });
    expect(result.email_body).toContain("free sample of your new homepage");
    expect(result.email_subject).toBe("A new website for Acme Cleaning?");
    expect(issues).toEqual([]);
  });
});
