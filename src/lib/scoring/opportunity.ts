/**
 * Software Opportunity Score (0–100): how likely this person has a real business with a problem software could solve.
 * Independent of the Creator Quality Score. Deterministic: the same inputs always give the same score.
 *
 * Rules (from the product brief):
 * - Points only from evidence: a quoted excerpt with its source. No evidence → 0 for that factor.
 * - Never infer a need from niche alone. Hypotheses never earn points.
 * - "confirmed" = stated by the creator in their own words; "observed" = visible on their pages/links.
 */
import { sliceSafe } from "@/lib/text";

export type EvidenceCategory = "confirmed" | "observed" | "hypothesis";
export type EvidenceSource = "bio" | "caption" | "website" | "link" | "metrics" | "profile" | "manual" | "ai";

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
  version: 1;
  total: number;
  priority: OpportunityPriority;
  factors: OpportunityFactor[];
  /** Sum of manual adjustments included in `total` (audit trail lives in score_adjustments). */
  adjustment: number;
  sources: { bio: boolean; captions: number; pages: number };
}

export type FactorKey = "business" | "operations" | "software_interest" | "digital_product" | "audience" | "workflows" | "collaboration";

export const FACTORS: { key: FactorKey; label: string; max: number }[] = [
  { key: "business", label: "Existing business or monetization", max: 20 },
  { key: "operations", label: "Evidence of operational problems", max: 20 },
  { key: "software_interest", label: "Explicit software/product interest", max: 20 },
  { key: "digital_product", label: "Potential for a useful digital product", max: 15 },
  { key: "audience", label: "Existing audience and distribution", max: 10 },
  { key: "workflows", label: "Recurring business workflows", max: 10 },
  { key: "collaboration", label: "Collaboration signals", max: 5 },
];

export interface OpportunityInput {
  bio?: string | null;
  captions?: { text: string; url?: string | null; date?: string | null }[];
  pages?: { url: string; text?: string | null; links?: string[] | null }[];
  externalUrl?: string | null;
  businessEmail?: string | null;
  followers?: number | null;
  engagementRate?: number | null;
  /** AI-extracted, evidence-cited facts (step 2). Only confirmed/observed ones can earn points. */
  facts?: { factor: FactorKey; category: EvidenceCategory; excerpt: string; url?: string | null; signal: string }[];
  /** Net manual adjustment (from score_adjustments). */
  adjustment?: number;
  /** Google Maps listing facts. Present only for local businesses. */
  listing?: BusinessListing;
}

export interface BusinessListing {
  category: string | null;
  reviewCount: number | null;
  /** The listing names its own website (not a Facebook page). */
  hasWebsite: boolean;
  /** Website listed, fetched, and every fetch failed. */
  websiteFailed: boolean;
  /** Booking/reservation links from the listing itself. */
  bookingLinks: string[];
  now?: Date;
}

/** Businesses that run on appointments: online booking is the obvious software win for them. */
const APPOINTMENT_CATEGORY =
  /\b(dent(ist|al)|orthodont|salon|barber|spa|nail|beauty|lash|brow|massage|chiropract|physio|physical therap|clinic|doctor|medical|veterinar|vet\b|optometr|tattoo|gym|fitness|yoga|pilates|personal trainer|studio|tutor|driving school|lawyer|attorney|law firm|accountant|tax|consult|groomer|grooming|photographer|therap|counsel|psycholog|dermatolog|aesthetic|med ?spa|plumb|electric|hvac|cleaning|mechanic|auto repair)/i;
/** Online booking/ordering on a site or listing. */
const BOOKING_LINK =
  /(calendly|acuityscheduling|squareup|square\.site|vagaro|fresha|mindbody|setmore|booksy|glossgenius|schedulicity|zenoti|janeapp|opentable|resy\.com|toasttab|zocdoc|nexhealth|localmed|simplepractice|housecallpro|jobber|servicetitan|book(ing)?[-./]|\/book\b|appointments?)/i;

function listingSignals(l: BusinessListing, pages: NonNullable<OpportunityInput["pages"]>, record: (f: FactorKey, signal: string, pts: number, ev: OpportunityEvidence) => void) {
  const ev = (signal: string, excerpt: string, url?: string | null): OpportunityEvidence => ({ source: "profile", category: "observed", excerpt, url: url ?? null, signal });
  const reviews = l.reviewCount ?? 0;
  if (reviews >= 20) record("business", "established local business", reviews >= 100 ? 20 : 15, ev("established local business", `Google Maps listing with ${reviews.toLocaleString("en")} reviews`));
  if (reviews >= 100) record("audience", "large customer base", 6, ev("large customer base", `${reviews.toLocaleString("en")} customers left a review`));

  if (!l.hasWebsite) record("operations", "no website", 15, ev("no website", "Google Maps listing has no website of its own"));
  else if (l.websiteFailed) record("operations", "website down or unreachable", 12, ev("website down or unreachable", "The listed website could not be loaded"));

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
    // Only claim "no online booking" when we actually looked at their site (or they have none).
    if (!bookable && (!l.hasWebsite || pages.length))
      record("software_interest", "no online booking", 12, ev("no online booking", l.hasWebsite ? "No online booking found on their website" : "No website, so customers can only book by phone"));
  }
}

type Rule = { factor: FactorKey; signal: string; points: number; re: RegExp };

/** Text rules. Points are per distinct signal; each factor is capped at its max. */
const TEXT_RULES: Rule[] = [
  // Existing business or monetization — they sell something.
  { factor: "business", signal: "offers coaching/services", points: 10, re: /\b(1[:\-]1|one[- ]on[- ]one|online coaching|personal training|coaching (program|plans?|clients)|book (a|your) (session|consult|call|appointment)|consultations?|private (sessions?|clients))\b/i },
  { factor: "business", signal: "sells products/programs", points: 10, re: /\b(shop now|buy now|my (store|shop)|merch|meal plans?|training programs?|workout programs?|e-?books?|online course|presets|templates|guides? for sale|pre-?orders?)\b/i },
  { factor: "business", signal: "runs a studio/business", points: 8, // Ownership wording required: a bare topic word like "gym" or "studio" is niche, not evidence of a business.
    re: /\b((my|our) (studio|salon|clinic|gym|bakery|restaurant|kitchen|shop|business|brand|practice)|(studio|salon|gym|clinic|shop|business|brand) owner|owner (of|@)|founder (of|@)|co-?founder|small business|llc|pty ltd)\b/i },
  { factor: "business", signal: "states pricing", points: 6, re: /(\$\s?\d{2,}|\bprices?\b|\bpricing\b|\brates\b|\bdeposits?\b)/i },
  // Operational problems — manual or overloaded processes they mention.
  { factor: "operations", signal: "takes bookings by DM/text/email", points: 10, re: /\b(dm (me )?(to|for) (book|order|appointments?|bookings?|inquir(y|ies)|pricing)|text (me )?to book|email (me )?(to|for) (book|order)|booking (via|through) dms?)\b/i },
  { factor: "operations", signal: "books full / waitlist", points: 8, re: /\b(books? (are |is )?(closed|full)|fully booked|waitlist|wait list|limited spots|spots (are )?filling)\b/i },
  { factor: "operations", signal: "manual forms/payments", points: 8, re: /\b(google forms?|fill out (the|this|my) form|venmo|zelle|cash ?app|paypal me|e-?transfer|bank transfer|spreadsheet)\b/i },
  { factor: "operations", signal: "states an operational pain", points: 10, re: /\b(overwhelmed|can'?t keep up|behind on (orders|emails|messages)|so many (dms|messages|orders)|struggling (with|to) (manage|track|organi[sz]e)|admin work|takes (me )?(hours|forever) to)\b/i },
  // Explicit software/product interest — only their own words.
  { factor: "software_interest", signal: "building or launching an app", points: 20, re: /\b(building (an|my|our) app|my (new )?app|our app|app (is )?(coming|launching) soon|launching (an|my|our) app|beta testers?|app waitlist)\b/i },
  { factor: "software_interest", signal: "looking for a developer/tech partner", points: 20, re: /\b(looking for (a )?(developer|dev|programmer|technical co-?founder|tech partner)|need (a )?(developer|website built|app built)|hiring (a )?(developer|dev))\b/i },
  { factor: "software_interest", signal: "mentions SaaS/platform idea", points: 12, re: /\b(saas|software idea|platform (idea|for)|startup idea|building a (tool|platform|product))\b/i },
  // Potential for a useful digital product — repeatable assets they already make.
  { factor: "digital_product", signal: "repeatable programs/plans", points: 8, re: /\b(meal plans?|training programs?|workout (plans?|programs?)|\d+[- ]?(day|week) (challenge|program|plan)|macros?|recipes? (book|e-?book|collection))\b/i },
  { factor: "digital_product", signal: "courses/templates/guides", points: 8, re: /\b(online course|(?<!of )course|masterclass|workshop|templates?|guides?|e-?books?|presets|tutorials?)\b/i },
  { factor: "digital_product", signal: "community/membership", points: 7, re: /\b(community|members?(hip)?|subscribers? only|private group|discord|skool|patreon)\b/i },
  // Recurring workflows — things that repeat for every client.
  { factor: "workflows", signal: "regular client check-ins/classes", points: 6, re: /\b(weekly check-?ins?|check-?ins|accountability|classes|class schedule|sessions per (week|month)|clients?)\b/i },
  { factor: "workflows", signal: "subscriptions/memberships", points: 6, re: /\b(monthly|subscription|membership|recurring|per month|\/mo\b)/i },
  { factor: "workflows", signal: "appointments/scheduling", points: 6, re: /\b(appointments?|scheduling|schedule (a|your)|availability|calendar)\b/i },
  // Collaboration signals.
  { factor: "collaboration", signal: "open to collaborations", points: 3, re: /\b(collabs?|collaborations?|partnerships?|business inquir(y|ies)|work with me|let'?s work together)\b/i },
];

/** Link/host rules: what a link points to says what the business runs on. All "observed". */
const LINK_RULES: { factor: FactorKey; signal: string; points: number; re: RegExp }[] = [
  { factor: "business", signal: "booking platform", points: 10, re: /(calendly\.com|acuityscheduling\.com|squareup\.com\/appointments|square\.site|book\.squareup|vagaro\.com|fresha\.com|mindbodyonline\.com|setmore\.com|booksy\.com|glossgenius\.com|schedulicity\.com|tattoodo\.com|zenoti\.com|janeapp\.com)/i },
  { factor: "business", signal: "online store / checkout", points: 10, re: /(stan\.store|myshopify\.com|shopify\.com|etsy\.com|gumroad\.com|lemonsqueezy\.com|payhip\.com|buymeacoffee\.com|ko-fi\.com|teespring|bigcartel\.com|square\.site|checkout\.stripe\.com|buy\.stripe\.com)/i },
  { factor: "digital_product", signal: "course/membership platform", points: 8, re: /(kajabi\.com|mykajabi\.com|teachable\.com|thinkific\.com|podia\.com|skool\.com|circle\.so|patreon\.com|trainerize\.com|truecoach\.co|everfit\.io|mighty(networks)?\.com|whop\.com)/i },
  { factor: "operations", signal: "manual intake form", points: 6, re: /(docs\.google\.com\/forms|forms\.gle|typeform\.com|jotform\.com|tally\.so|airtable\.com\/shr)/i },
  { factor: "workflows", signal: "client management/booking tool", points: 6, re: /(calendly\.com|acuityscheduling\.com|vagaro\.com|fresha\.com|mindbodyonline\.com|trainerize\.com|truecoach\.co|everfit\.io|janeapp\.com|glossgenius\.com)/i },
];

const clip = (s: string, i: number, len = 140) => {
  const start = Math.max(0, i - 50);
  return (start > 0 ? "…" : "") + sliceSafe(s, start, start + len).replace(/\s+/g, " ").trim() + (start + len < s.length ? "…" : "");
};

export function opportunityPriority(total: number): OpportunityPriority {
  if (total >= 80) return "high";
  if (total >= 65) return "promising";
  if (total >= 50) return "research";
  return "low";
}

export const OPPORTUNITY_LABELS: Record<OpportunityPriority, string> = {
  high: "High opportunity",
  promising: "Promising",
  research: "Needs research",
  low: "Low priority",
};

export function scoreOpportunity(input: OpportunityInput): OpportunityBreakdown {
  const found = new Map<FactorKey, Map<string, { points: number; ev: OpportunityEvidence }>>();
  const record = (factor: FactorKey, signal: string, points: number, ev: OpportunityEvidence) => {
    if (ev.category === "hypothesis") return; // hypotheses never earn points
    const m = found.get(factor) ?? new Map();
    if (!m.has(signal)) m.set(signal, { points, ev }); // one award per distinct signal
    found.set(factor, m);
  };

  // Text sources, in order of trust: the creator's own bio, their own site, then captions.
  const texts: { source: EvidenceSource; category: EvidenceCategory; text: string; url?: string | null; date?: string | null }[] = [];
  if (input.bio?.trim()) texts.push({ source: "bio", category: "confirmed", text: input.bio });
  for (const p of input.pages ?? []) if (p.text?.trim()) texts.push({ source: "website", category: "confirmed", text: p.text, url: p.url });
  for (const c of input.captions ?? []) if (c.text?.trim()) texts.push({ source: "caption", category: "confirmed", text: c.text, url: c.url, date: c.date });

  for (const t of texts)
    for (const r of TEXT_RULES) {
      const m = r.re.exec(t.text);
      if (m) record(r.factor, r.signal, r.points, { source: t.source, category: t.category, excerpt: clip(t.text, m.index), url: t.url ?? null, date: t.date ?? null, signal: r.signal });
    }

  const links = [input.externalUrl, ...(input.pages ?? []).flatMap((p) => p.links ?? [])].filter((l): l is string => !!l);
  for (const link of links)
    for (const r of LINK_RULES)
      if (r.re.test(link)) record(r.factor, r.signal, r.points, { source: "link", category: "observed", excerpt: link, url: link, signal: r.signal });

  if (input.businessEmail) record("collaboration", "public business email", 2, { source: "profile", category: "observed", excerpt: "Lists a public business email", signal: "public business email" });

  // Audience & distribution: measured, not inferred.
  const f = input.followers;
  if (f != null && f >= 2_000) {
    const pts = f >= 100_000 ? 8 : f >= 25_000 ? 6 : f >= 10_000 ? 5 : 3;
    record("audience", "follower base", pts, { source: "metrics", category: "observed", excerpt: `${f.toLocaleString("en")} followers`, signal: "follower base" });
  }
  if (input.engagementRate != null && input.engagementRate >= 0.03)
    record("audience", "engaged audience", 2, { source: "metrics", category: "observed", excerpt: `${(input.engagementRate * 100).toFixed(1)}% engagement on recent posts`, signal: "engaged audience" });

  if (input.listing) listingSignals(input.listing, input.pages ?? [], record);

  for (const fact of input.facts ?? []) record(fact.factor, fact.signal, Math.min(10, FACTORS.find((x) => x.key === fact.factor)!.max), { source: "ai", category: fact.category, excerpt: fact.excerpt, url: fact.url ?? null, signal: fact.signal });

  const factors: OpportunityFactor[] = FACTORS.map(({ key, label, max }) => {
    const hits = [...(found.get(key)?.values() ?? [])];
    const points = Math.min(max, hits.reduce((a, h) => a + h.points, 0));
    return {
      key,
      label,
      max,
      points,
      evidence: hits.map((h) => h.ev),
      explanation: hits.length ? `Signals: ${hits.map((h) => h.ev.signal).join(", ")}.` : "No evidence found — 0 points.",
    };
  });
  const raw = factors.reduce((a, x) => a + x.points, 0);
  const adjustment = Math.round(input.adjustment ?? 0);
  const total = Math.max(0, Math.min(100, raw + adjustment));
  return {
    version: 1,
    total,
    priority: opportunityPriority(total),
    factors,
    adjustment,
    sources: { bio: !!input.bio?.trim(), captions: input.captions?.length ?? 0, pages: (input.pages ?? []).filter((p) => p.text || p.links?.length).length },
  };
}

/**
 * Combined prospect score: opportunity weighted above creator quality (the business goal is software clients,
 * not reach). Both scores stay visible everywhere; this only orders lists.
 */
export function prospectScore(opportunity: number | null, quality: number | null): number | null {
  if (opportunity == null && quality == null) return null;
  return Math.round(0.65 * (opportunity ?? 0) + 0.35 * (quality ?? 0));
}
