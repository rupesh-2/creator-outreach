/**
 * Software Opportunity Score (0–100): how likely this lead has a real business with a problem software could solve.
 * Independent of the Quality Score. Deterministic: the same inputs and weights always give the same score.
 *
 * Rules (from the product brief):
 * - Points only from evidence: a quoted excerpt with its source. No evidence → 0 for that factor.
 * - Never infer a need from niche alone. Hypotheses are shown but never earn points.
 * - "confirmed" = stated by the lead in their own words, or verified by you;
 *   "observed" = visible on their pages, links or listing, but not stated as such.
 * - One piece of evidence counts once: a phrase or link that matches several rules is credited to the first factor
 *   (in weight order) and skipped by the rest.
 * - Weights and priority thresholds come from Settings (see ./config).
 */
import { sliceSafe } from "@/lib/text";
import {
  DEFAULT_SCORING_CONFIG,
  OPPORTUNITY_FACTORS,
  scaled,
  totalOf,
  type OpportunityFactorKey,
  type ScoringConfig,
} from "./config";

export const OPPORTUNITY_SCORE_VERSION = 2;

export type EvidenceCategory = "confirmed" | "observed" | "hypothesis";
export type EvidenceSource = "bio" | "caption" | "website" | "link" | "metrics" | "profile" | "manual" | "import" | "ai";
export type FactorKey = OpportunityFactorKey;

export interface OpportunityEvidence {
  source: EvidenceSource;
  category: EvidenceCategory;
  excerpt: string;
  url?: string | null;
  date?: string | null;
  signal: string; // which rule matched, e.g. "booking platform"
}

export interface OpportunityFactor {
  key: FactorKey;
  label: string;
  points: number;
  max: number;
  explanation: string;
  evidence: OpportunityEvidence[];
}

export type OpportunityPriority = "high" | "promising" | "research" | "low";

export interface OpportunityBreakdown {
  version: number;
  total: number;
  priority: OpportunityPriority;
  factors: OpportunityFactor[];
  /** Sum of manual adjustments included in `total` (audit trail lives in score_adjustments). */
  adjustment: number;
  sources: { bio: boolean; captions: number; pages: number };
  /** Hypotheses you recorded: listed for context, never scored. */
  hypotheses?: OpportunityEvidence[];
  thresholds?: ScoringConfig["thresholds"];
}

/** Factors in weight order (the order evidence is credited in); `max` is the default weight. */
export const FACTORS = OPPORTUNITY_FACTORS.map(({ key, label, weight }) => ({ key, label, max: weight }));

/** Evidence you recorded on the lead page (the `evidence` table). */
export interface ManualEvidence {
  factor: string | null;
  category: EvidenceCategory;
  signal: string | null;
  excerpt: string;
  url?: string | null;
  date?: string | null;
  source?: EvidenceSource;
}

export interface OpportunityInput {
  bio?: string | null;
  captions?: { text: string; url?: string | null; date?: string | null }[];
  pages?: { url: string; text?: string | null; links?: string[] | null }[];
  externalUrl?: string | null;
  businessEmail?: string | null;
  followers?: number | null;
  engagementRate?: number | null;
  /** AI-extracted, evidence-cited facts. Only confirmed/observed ones can earn points. */
  facts?: { factor: FactorKey; category: EvidenceCategory; excerpt: string; url?: string | null; signal: string }[];
  /** Evidence you recorded yourself. Confirmed earns 60% of the factor, observed 30%, hypothesis nothing. */
  manual?: ManualEvidence[];
  /** Net manual adjustment (from score_adjustments). */
  adjustment?: number;
  /** Google Maps listing facts. Present only for local businesses. */
  listing?: BusinessListing;
  config?: ScoringConfig;
}

export interface BusinessListing {
  category: string | null;
  reviewCount: number | null;
  /** The listing names its own website (not a Facebook page). */
  hasWebsite: boolean;
  /** What the listing links to when that isn't their own site (e.g. a Facebook page). */
  listedWebsite?: string | null;
  /** Website listed, and it is really broken (not just refusing our bot). */
  websiteFailed: boolean;
  /** Booking/reservation links from the listing itself. */
  bookingLinks: string[];
  now?: Date;
}

/**
 * A rule's points are on the scale of the factor's default weight (e.g. 10 of software interest's 20);
 * the earned share is then applied to the configured weight.
 */
type Rule = { factor: FactorKey; signal: string; points: number; category: EvidenceCategory; re: RegExp };

const TEXT_RULES: Rule[] = [
  // Explicit software/developer interest — only their own words.
  { factor: "software_interest", signal: "building or launching an app", points: 20, category: "confirmed", re: /\b(building (an|my|our) app|my (new )?app\b|our app\b|app (is )?(coming|launching) soon|launching (an|my|our) app|beta testers?|app waitlist)/i },
  { factor: "software_interest", signal: "looking for a developer/tech partner", points: 20, category: "confirmed", re: /\b(looking for (a )?(developer|dev|programmer|technical co-?founder|tech partner)|need (a )?(developer|website built|app built|new website)|hiring (a )?(developer|web designer))\b/i },
  { factor: "software_interest", signal: "mentions a software/platform idea", points: 12, category: "confirmed", re: /\b(saas|software idea|startup idea|building a (tool|platform|software))\b/i },
  // Identifiable operational problem — manual or overloaded processes they describe.
  { factor: "operations", signal: "states an operational pain", points: 12, category: "confirmed", re: /\b(overwhelmed|can'?t keep up|behind on (orders|emails|messages)|so many (dms|messages|orders)|struggling (with|to) (manage|track|organi[sz]e)|admin work|takes (me )?(hours|forever) to)\b/i },
  { factor: "operations", signal: "takes bookings/orders by DM, text or email", points: 10, category: "confirmed", re: /\b(dm (me )?(to|for) (book|order|appointments?|bookings?|inquir(y|ies)|pricing)|text (me )?to (book|order)|email (me )?(to|for) (book|order)|booking (via|through) dms?|orders? (via|through|by) dms?)\b/i },
  { factor: "operations", signal: "manual forms or payments", points: 8, category: "observed", re: /\b(google forms?|fill out (the|this|my) form|venmo|zelle|cash ?app|paypal\.me|e-?transfer|bank transfer)\b/i },
  // Existing business or monetization — they sell something.
  { factor: "business", signal: "offers coaching/services", points: 8, category: "confirmed", re: /\b(1[:\-]1|one[- ]on[- ]one|online coaching|personal training|coaching (program|plans?|clients)|book (a|your) (session|consult|call|appointment)|consultations?|private (sessions?|clients))\b/i },
  { factor: "business", signal: "runs a studio/business", points: 8, category: "confirmed", // Ownership wording required: "gym" or "studio" alone is niche, not a business.
    re: /\b((my|our) (studio|salon|clinic|gym|bakery|restaurant|kitchen|shop|business|brand|practice|agency)|(studio|salon|gym|clinic|shop|business|brand) owner|owner (of|@)|founder (of|@)|co-?founder|small business|llc|pty ltd)\b/i },
  { factor: "business", signal: "sells products", points: 6, category: "confirmed", re: /\b(shop now|buy now|my (store|shop)\b|merch\b|pre-?orders?|order (now|online|today))\b/i },
  { factor: "business", signal: "states pricing", points: 5, category: "observed", re: /(\$\s?\d{2,}(?:\.\d{2})?\b|\b(pricing|price list|my rates|starting at)\b|\bdeposits? (required|to book)\b)/i },
  // Digital product potential — repeatable assets they already make.
  { factor: "digital_product", signal: "repeatable programs/plans", points: 8, category: "observed", re: /\b(meal plans?|training programs?|workout (plans?|programs?)|\d+[- ]?(day|week) (challenge|program|plan)|recipes? (book|e-?book|collection))\b/i },
  { factor: "digital_product", signal: "courses/guides/templates", points: 8, category: "confirmed", re: /\b(online course|my course|course (launch|is live|enrollment)|masterclass|workshops?|templates? (pack|shop|for sale)|e-?books?|presets)\b/i },
  { factor: "digital_product", signal: "paid community/membership", points: 7, category: "confirmed", re: /\b(paid community|private (community|group)|membership|members[- ]only|subscribers? only|discord server|skool|patreon)\b/i },
  // Repetitive workflows — things that repeat for every client.
  { factor: "workflows", signal: "regular client check-ins/classes", points: 5, category: "observed", re: /\b((weekly|monthly|daily) check-?ins?|check-?in calls?|accountability calls?|class schedule|sessions? per (week|month))\b/i },
  { factor: "workflows", signal: "recurring billing", points: 5, category: "observed", re: /\b(monthly (membership|subscription|plan|fee)|subscriptions?|recurring (clients|payments|billing)|per month)\b|\/mo(nth)?\b/i },
  { factor: "workflows", signal: "appointments", points: 5, category: "observed", re: /\b(appointments?|booking calendar|schedule (a|your) (session|call|appointment|class))\b/i },
  // Audience or customer demand — people already want what they sell.
  { factor: "demand", signal: "fully booked / waitlist / sold out", points: 7, category: "confirmed", re: /\b(books? (are |is )?(closed|full)|fully booked|wait ?list|limited spots|spots (are )?filling|sold out)\b/i },
  { factor: "demand", signal: "states a client count", points: 5, category: "confirmed", re: /\b((helped|coached|trained|served) (over )?\d{2,}[,\d]*\+? |\d{2,}[,\d]*\+? (happy )?)(clients|students|customers|members)\b/i },
  { factor: "demand", signal: "client testimonials/results", points: 3, category: "observed", re: /\b(testimonials?|client (results|wins|transformations?)|success stories)\b/i },
  // Collaboration intent.
  { factor: "collaboration", signal: "open to collaborations", points: 5, category: "confirmed", re: /\b(collabs?|collaborations?|partnerships?|business inquir(y|ies)|work with me|let'?s work together|open to (projects|opportunities))\b/i },
];

/** Link/host rules: what a link points to says what the business runs on. All "observed". Each link counts once. */
const LINK_RULES: Rule[] = [
  { factor: "operations", signal: "manual intake form", points: 6, category: "observed", re: /(docs\.google\.com\/forms|forms\.gle|typeform\.com|jotform\.com|tally\.so|airtable\.com\/shr)/i },
  { factor: "business", signal: "booking platform", points: 8, category: "observed", re: /(calendly\.com|acuityscheduling\.com|squareup\.com\/appointments|book\.squareup|vagaro\.com|fresha\.com|mindbodyonline\.com|setmore\.com|booksy\.com|glossgenius\.com|schedulicity\.com|tattoodo\.com|zenoti\.com|janeapp\.com)/i },
  { factor: "business", signal: "online store / checkout", points: 8, category: "observed", re: /(stan\.store|myshopify\.com|shopify\.com|etsy\.com|gumroad\.com|lemonsqueezy\.com|payhip\.com|buymeacoffee\.com|ko-fi\.com|teespring|bigcartel\.com|square\.site|checkout\.stripe\.com|buy\.stripe\.com)/i },
  { factor: "digital_product", signal: "course/membership platform", points: 8, category: "observed", re: /(kajabi\.com|mykajabi\.com|teachable\.com|thinkific\.com|podia\.com|skool\.com|circle\.so|patreon\.com|mighty(networks)?\.com|whop\.com)/i },
  { factor: "workflows", signal: "client coaching app", points: 5, category: "observed", re: /(trainerize\.com|truecoach\.co|everfit\.io|practicebetter\.io|healthie\.com)/i },
];

const ORDER = new Map(FACTORS.map((f, i) => [f.key, i]));
const byFactorOrder = (a: Rule, b: Rule) => ORDER.get(a.factor)! - ORDER.get(b.factor)!;
const TEXT_RULES_ORDERED = [...TEXT_RULES].sort(byFactorOrder);
const LINK_RULES_ORDERED = [...LINK_RULES].sort(byFactorOrder);

/** Manual evidence share of a factor, by category. */
export const MANUAL_SHARE: Record<EvidenceCategory, number> = { confirmed: 0.6, observed: 0.3, hypothesis: 0 };

const clip = (s: string, i: number, len = 140) => {
  const start = Math.max(0, i - 50);
  return (start > 0 ? "…" : "") + sliceSafe(s, start, start + len).replace(/\s+/g, " ").trim() + (start + len < s.length ? "…" : "");
};

export function opportunityPriority(total: number, thresholds = DEFAULT_SCORING_CONFIG.thresholds): OpportunityPriority {
  if (total >= thresholds.high) return "high";
  if (total >= thresholds.promising) return "promising";
  if (total >= thresholds.research) return "research";
  return "low";
}

export const OPPORTUNITY_LABELS: Record<OpportunityPriority, string> = {
  high: "High opportunity",
  promising: "Promising",
  research: "Needs research",
  low: "Low priority",
};

/** Appointment-based businesses: online booking is the obvious software win for them. */
const APPOINTMENT_CATEGORY =
  /\b(dent(ist|al)|orthodont|salon|barber|spa|nail|beauty|lash|brow|massage|chiropract|physio|physical therap|clinic|doctor|medical|veterinar|vet\b|optometr|tattoo|gym|fitness|yoga|pilates|personal trainer|studio|tutor|driving school|lawyer|attorney|law firm|accountant|tax|consult|groomer|grooming|photographer|therap|counsel|psycholog|dermatolog|aesthetic|med ?spa|plumb|electric|hvac|cleaning|mechanic|auto repair)/i;
/** Online booking/ordering on a site or listing. */
const BOOKING_LINK =
  /(calendly|acuityscheduling|squareup|square\.site|vagaro|fresha|mindbody|setmore|booksy|glossgenius|schedulicity|zenoti|janeapp|opentable|resy\.com|toasttab|zocdoc|nexhealth|localmed|simplepractice|housecallpro|jobber|servicetitan|book(ing)?[-./]|\/book\b|appointments?)/i;

/** Recorded only when the site is really broken. Older scores used other wording for mere bot refusals, so messages check for this text. */
export const SITE_DOWN_EXCERPT = "The listed website no longer exists or returns an error";

/** Names the page a listing links to instead of a website: "a Facebook page", "an Instagram page", "yelp.com". */
export function linkedInstead(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/facebook\.com|fb\.me/i.test(url)) return "a Facebook page";
  if (/instagram\.com/i.test(url)) return "an Instagram page";
  return url.replace(/^https?:\/\/(www\.)?/i, "").split(/[/?#]/)[0] || null;
}

type Recorder = (factor: FactorKey, signal: string, points: number, ev: OpportunityEvidence) => void;

function listingSignals(l: BusinessListing, pages: NonNullable<OpportunityInput["pages"]>, record: Recorder) {
  const ev = (signal: string, excerpt: string, url?: string | null): OpportunityEvidence => ({ source: "profile", category: "observed", excerpt, url: url ?? null, signal });
  const reviews = l.reviewCount ?? 0;
  if (reviews >= 20) record("business", "established local business", reviews >= 100 ? 15 : 11, ev("established local business", `Google Maps listing with ${reviews.toLocaleString("en")} reviews`));
  if (reviews >= 50) record("demand", "steady customer demand", reviews >= 200 ? 8 : 5, ev("steady customer demand", `${reviews.toLocaleString("en")} customers left a review`));

  const instead = l.hasWebsite ? null : linkedInstead(l.listedWebsite);
  if (!l.hasWebsite)
    record("operations", "no website", 15, ev("no website", instead ? `Google Maps listing links to ${instead}, not a website of its own` : "Google Maps listing has no website of its own", instead ? l.listedWebsite : null));
  else if (l.websiteFailed) record("operations", "website down or unreachable", 12, ev("website down or unreachable", SITE_DOWN_EXCERPT));

  const year = (l.now ?? new Date()).getFullYear();
  for (const p of pages) {
    if (/^http:\/\//i.test(p.url)) record("operations", "site not secure (no HTTPS)", 6, ev("site not secure (no HTTPS)", `Site is served over plain http: ${p.url}`, p.url));
    // Latest copyright year on the page; a stale footer usually means nobody maintains the site.
    const years = [...(p.text ?? "").matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?((?:19|20)\d{2})/gi)].map((m) => Number(m[1]));
    if (years.length) {
      const latest = Math.max(...years);
      if (latest <= year - 3) record("operations", "outdated website", 8, ev("outdated website", `Footer says © ${latest}`, p.url));
    }
  }

  if (l.category && APPOINTMENT_CATEGORY.test(l.category)) {
    record("workflows", "appointment-based business", 6, ev("appointment-based business", `Category: ${l.category}`));
    const links = [...l.bookingLinks, ...pages.flatMap((p) => p.links ?? [])];
    const bookable = links.some((x) => BOOKING_LINK.test(x)) || pages.some((p) => /\b(book (now|online|an appointment)|schedule (online|now)|online booking)\b/i.test(p.text ?? ""));
    // Only claim "no online booking" when we actually looked at their site (or they have none, not even a social page).
    if (!bookable && !instead && (!l.hasWebsite || pages.length))
      record("software_interest", "no online booking", 12, ev("no online booking", l.hasWebsite ? "No online booking found on their website" : "No website, so customers can only book by phone"));
  }
}

export function scoreOpportunity(input: OpportunityInput): OpportunityBreakdown {
  const config = input.config ?? DEFAULT_SCORING_CONFIG;
  const defaults = new Map(FACTORS.map((f) => [f.key, f.max]));
  const found = new Map<FactorKey, Map<string, { points: number; ev: OpportunityEvidence }>>();
  const hypotheses: OpportunityEvidence[] = [];
  const record: Recorder = (factor, signal, points, ev) => {
    if (ev.category === "hypothesis") return void hypotheses.push(ev); // shown, never scored
    const m = found.get(factor) ?? new Map();
    if (!m.has(signal)) m.set(signal, { points, ev }); // one award per distinct signal
    found.set(factor, m);
  };

  // Text sources, in order of trust: the lead's own bio, their own site, then captions.
  const texts: { source: EvidenceSource; text: string; url?: string | null; date?: string | null }[] = [];
  if (input.bio?.trim()) texts.push({ source: "bio", text: input.bio });
  for (const p of input.pages ?? []) if (p.text?.trim()) texts.push({ source: "website", text: p.text, url: p.url });
  for (const c of input.captions ?? []) if (c.text?.trim()) texts.push({ source: "caption", text: c.text, url: c.url, date: c.date });

  for (const t of texts) {
    // Spans of this text already credited to a factor: the same words can't count twice.
    const claimed: [number, number][] = [];
    for (const r of TEXT_RULES_ORDERED) {
      if (found.get(r.factor)?.has(r.signal)) continue;
      for (const m of t.text.matchAll(new RegExp(r.re.source, r.re.flags + "g"))) {
        const a = m.index, b = m.index + m[0].length;
        if (claimed.some(([x, y]) => a < y && b > x)) continue;
        claimed.push([a, b]);
        record(r.factor, r.signal, r.points, { source: t.source, category: r.category, excerpt: clip(t.text, a), url: t.url ?? null, date: t.date ?? null, signal: r.signal });
        break;
      }
    }
  }

  const links = [...new Set([input.externalUrl, ...(input.pages ?? []).flatMap((p) => p.links ?? [])].filter((l): l is string => !!l))];
  for (const link of links) {
    const r = LINK_RULES_ORDERED.find((x) => x.re.test(link)); // a link is one piece of evidence
    if (r) record(r.factor, r.signal, r.points, { source: "link", category: r.category, excerpt: link, url: link, signal: r.signal });
  }

  if (input.businessEmail) record("collaboration", "public business email", 3, { source: "profile", category: "observed", excerpt: "Lists a public business email", signal: "public business email" });

  // Audience size alone earns nothing; an engaged audience of real size is observed demand.
  const f = input.followers, er = input.engagementRate;
  if (f != null && f >= 10_000 && er != null && er >= 0.03)
    record("demand", "large engaged audience", 4, {
      source: "metrics",
      category: "observed",
      excerpt: `${f.toLocaleString("en")} followers with ${(er * 100).toFixed(1)}% engagement on recent posts`,
      signal: "large engaged audience",
    });

  if (input.listing) listingSignals(input.listing, input.pages ?? [], record);

  for (const fact of input.facts ?? [])
    if (defaults.has(fact.factor))
      record(fact.factor, `AI: ${fact.signal}`, defaults.get(fact.factor)! * 0.5, { source: "ai", category: fact.category, excerpt: fact.excerpt, url: fact.url ?? null, signal: fact.signal });

  input.manual?.forEach((e, i) => {
    const ev: OpportunityEvidence = { source: e.source ?? "manual", category: e.category, excerpt: e.excerpt, url: e.url ?? null, date: e.date ?? null, signal: e.signal || "recorded by you" };
    if (e.category === "hypothesis") return void hypotheses.push(ev);
    if (!e.factor || !defaults.has(e.factor as FactorKey)) return;
    const key = e.factor as FactorKey;
    record(key, `manual #${i}`, defaults.get(key)! * MANUAL_SHARE[e.category], ev);
  });

  const factors = FACTORS.map(({ key, label, max: defaultMax }) => {
    const weight = config.opportunity[key];
    const hits = [...(found.get(key)?.values() ?? [])];
    const share = hits.reduce((a, h) => a + h.points, 0) / defaultMax;
    return {
      key,
      label,
      max: weight,
      points: scaled(share, weight),
      evidence: hits.map((h) => h.ev),
      explanation: !weight
        ? "Weight set to 0 in Settings — not counted."
        : hits.length
          ? `${Math.round(Math.min(1, share) * 100)}% of this factor from: ${hits.map((h) => h.ev.signal).join(", ")}.`
          : "No evidence found — 0 points.",
    } satisfies OpportunityFactor;
  });
  const raw = totalOf(factors.map((x) => ({ ...x, applicable: x.max > 0 })));
  const adjustment = Math.round(input.adjustment ?? 0);
  const total = Math.max(0, Math.min(100, raw + adjustment));
  return {
    version: OPPORTUNITY_SCORE_VERSION,
    total,
    priority: opportunityPriority(total, config.thresholds),
    factors,
    adjustment,
    sources: { bio: !!input.bio?.trim(), captions: input.captions?.length ?? 0, pages: (input.pages ?? []).filter((p) => p.text || p.links?.length).length },
    hypotheses,
    thresholds: config.thresholds,
  };
}

/** Share (0–1) of a factor that was earned, for reuse by the Quality Score's monetization factor. */
export function factorShare(b: OpportunityBreakdown | null | undefined, key: FactorKey): { share: number; signals: string[] } {
  const f = b?.factors.find((x) => x.key === key);
  if (!f || !f.max) return { share: 0, signals: [] };
  return { share: Math.min(1, f.points / f.max), signals: f.evidence.map((e) => e.signal) };
}

/**
 * Combined prospect score, used only to order lists: opportunity weighted above quality (the goal is software clients,
 * not reach). Both scores stay visible everywhere.
 */
export function prospectScore(opportunity: number | null, quality: number | null): number | null {
  if (opportunity == null && quality == null) return null;
  return Math.round(0.65 * (opportunity ?? 0) + 0.35 * (quality ?? 0));
}
