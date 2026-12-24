/**
 * Rule-based software opportunities: concrete things you could build for a lead, each tied to the evidence that
 * suggests it. Deterministic and free (no AI). Derived from the Software Opportunity Score's evidence, so they
 * only use confirmed/observed evidence — hypotheses never produce an opportunity.
 */
import { SITE_DOWN_EXCERPT, type OpportunityBreakdown, type OpportunityEvidence, type FactorKey } from "@/lib/scoring/opportunity";

export interface OpportunityIdea {
  id: string;
  /** Short name, e.g. "Online booking with reminders". */
  title: string;
  /** Lower-case noun phrase for subjects and follow-ups, e.g. "online booking". */
  short: string;
  /** The problem the evidence points to, in plain words about them. */
  problem: string;
  /** What you'd build, as one sentence that completes "for example, …". */
  idea: string;
  /** First line of a message: what you saw, taken from the strongest piece of evidence. Empty = write it yourself. */
  opening: string;
  /** Rough first-version scope, for your own planning (never put in a message automatically). */
  scope: string;
  evidence: (OpportunityEvidence & { factor: FactorKey })[];
  /** confirmed = at least one piece of evidence is in their own words (or verified by you). */
  strength: "confirmed" | "observed";
  /** Ordering: stronger evidence and higher-value problems first. */
  rank: number;
}

interface Rule {
  id: string;
  short: string;
  title: string;
  problem: string;
  idea: string;
  scope: string;
  /** Opportunity-score signals that trigger this rule. */
  signals: string[];
  value: number;
}

const RULES: Rule[] = [
  {
    id: "build_their_app",
    short: "your app idea",
    title: "Build the app they're planning",
    problem: "They've said they're building or want an app, or are looking for a developer.",
    idea: "helping build the first version of the app you mentioned",
    scope: "MVP of their idea: 2–4 core screens, auth, one key workflow.",
    signals: ["building or launching an app", "looking for a developer/tech partner", "mentions a software/platform idea"],
    value: 100,
  },
  {
    id: "online_booking",
    short: "online booking",
    title: "Online booking with reminders",
    problem: "Customers can't book online: bookings go through DMs, messages, email or the phone.",
    idea: "a simple online booking page with automatic reminders, so clients can book themselves",
    scope: "Booking page, availability, confirmation + reminder emails, admin calendar view.",
    signals: ["takes bookings/orders by DM, text or email", "no online booking"],
    value: 90,
  },
  {
    id: "website_refresh",
    short: "a new website",
    title: "A modern website that brings in bookings",
    problem: "Their web presence is missing, broken, insecure or out of date.",
    idea: "a fast, mobile-friendly website with your services, reviews and a way to book or ask for a quote",
    scope: "4–6 page site, HTTPS, contact/booking form, Google listing links, basic SEO.",
    signals: ["no website", "website down or unreachable", "outdated website", "site not secure (no HTTPS)"],
    value: 80,
  },
  {
    id: "intake_payments",
    short: "client intake and payments",
    title: "Client intake and payments in one place",
    problem: "Intake and payments are handled with generic forms or manual transfers.",
    idea: "a client intake form that takes payment and saves everything to one dashboard",
    scope: "Branded intake form, Stripe checkout, client list with statuses.",
    signals: ["manual intake form", "manual forms or payments"],
    value: 75,
  },
  {
    id: "admin_automation",
    short: "the admin side",
    title: "Automate the admin they described",
    problem: "They've said the admin side (messages, orders, tracking) takes too much time.",
    idea: "a small tool that takes the repetitive admin you mentioned off your plate",
    scope: "Discovery call first; usually a dashboard plus 1–2 automations.",
    signals: ["states an operational pain"],
    value: 85,
  },
  {
    id: "client_portal",
    short: "a client portal",
    title: "Client app for programs and check-ins",
    problem: "They deliver repeatable programs or regular check-ins to clients, likely by hand.",
    idea: "a simple client portal where clients get their plan, log check-ins and you see progress at a glance",
    scope: "Client login, program content, check-in form, coach dashboard.",
    signals: ["repeatable programs/plans", "regular client check-ins/classes"],
    value: 70,
  },
  {
    id: "membership",
    short: "a members' area",
    title: "Membership site with recurring billing",
    problem: "They run a membership, community or recurring plan.",
    idea: "a members' area with recurring billing, so sign-ups, renewals and access run themselves",
    scope: "Stripe subscriptions, gated content, member management.",
    signals: ["paid community/membership", "recurring billing"],
    value: 65,
  },
  {
    id: "digital_products",
    short: "selling your guides online",
    title: "Store for their digital products",
    problem: "They sell (or could sell) courses, guides or templates.",
    idea: "a clean store for your guides and courses, with instant delivery after payment",
    scope: "Product pages, checkout, automatic delivery, simple sales dashboard.",
    signals: ["courses/guides/templates"],
    value: 55,
  },
  {
    id: "appointment_system",
    short: "appointment reminders",
    title: "Scheduling and reminders for an appointment business",
    problem: "An appointment-based business, where no-shows and phone booking cost time.",
    idea: "online scheduling with reminder texts or emails to cut no-shows",
    scope: "Booking widget, reminders, staff calendar.",
    signals: ["appointment-based business", "appointments"],
    value: 50,
  },
];

/** What each signal lets you truthfully say you saw. */
const OPENINGS: Record<string, (e: OpportunityEvidence) => string> = {
  "building or launching an app": () => "I saw you're working on an app.",
  "looking for a developer/tech partner": () => "I saw you're looking for a developer.",
  "mentions a software/platform idea": () => "I saw you mention an idea for a software product.",
  "takes bookings/orders by DM, text or email": (e) =>
    `I noticed you take bookings ${/\bemail\b/i.test(e.excerpt) ? "by email" : /\btext\b/i.test(e.excerpt) ? "by text" : "through DMs"}.`,
  "no online booking": (e) => (/No website/.test(e.excerpt) ? "I noticed the only way to book with you seems to be by phone." : "I couldn't find a way to book with you online."),
  "no website": (e) => {
    const instead = e.excerpt.match(/links to (?:an? )?(.+?), not a website/)?.[1];
    if (!instead) return "I noticed your Google listing doesn't link to a website.";
    return `I noticed your Google listing links to ${/ page$/.test(instead) ? `your ${instead}` : instead} rather than a website of your own.`;
  },
  "website down or unreachable": (e) => (e.excerpt === SITE_DOWN_EXCERPT ? "I tried the website on your Google listing and it didn't load for me." : ""),
  "outdated website": (e) => `I noticed your website ${e.excerpt.replace(/^Footer says/, "footer still says")}.`,
  "site not secure (no HTTPS)": () => "I noticed your website loads without HTTPS, so browsers label it “Not secure”.",
  "manual intake form": () => "I noticed new clients sign up through a separate form.",
  "manual forms or payments": () => "I noticed sign-ups and payments are handled by hand.",
  "states an operational pain": () => "I saw you mention how much admin you're juggling.",
  "repeatable programs/plans": () => "I saw you offer programs and plans to your clients.",
  "regular client check-ins/classes": () => "I saw you run regular check-ins with clients.",
  "paid community/membership": () => "I saw you run a membership.",
  "recurring billing": () => "I saw you offer monthly plans.",
  "courses/guides/templates": () => "I saw you put out courses and guides.",
  "appointment-based business": () => "I noticed your business works by appointment.",
  appointments: () => "I noticed you work by appointment.",
};

/** No website at all is the clearest problem to show: lead with it over everything but an explicit app request. */
const NO_WEBSITE_BONUS = 35;
const STRENGTH_BONUS = { confirmed: 20, observed: 0 } as const;

/** Opportunities supported by the lead's scored evidence, strongest first. Your own recorded evidence adds one per factor. */
export function detectOpportunities(b: OpportunityBreakdown | null | undefined): OpportunityIdea[] {
  if (!b) return [];
  const all = b.factors.flatMap((f) => f.evidence.map((e) => ({ ...e, factor: f.key })));
  const out: OpportunityIdea[] = [];
  const used = new Set<object>();

  for (const r of RULES) {
    const evidence = all.filter((e) => r.signals.includes(e.signal));
    if (!evidence.length) continue;
    // Booking covers scheduling: don't pitch both to the same lead.
    if (r.id === "appointment_system" && out.some((o) => o.id === "online_booking")) continue;
    evidence.forEach((e) => used.add(e));
    const strength = evidence.some((e) => e.category === "confirmed") ? "confirmed" : "observed";
    const lead = [...evidence].sort((a, b) => (a.category === "confirmed" ? 0 : 1) - (b.category === "confirmed" ? 0 : 1))[0];
    const opening = OPENINGS[lead.signal]?.(lead) ?? "";
    out.push({ id: r.id, short: r.short, title: r.title, problem: r.problem, idea: r.idea, opening, scope: r.scope, evidence, strength, rank: r.value + (evidence.some((e) => e.signal === "no website") ? NO_WEBSITE_BONUS : STRENGTH_BONUS[strength]) });
  }

  // Your own notes on problem factors become an opportunity of their own, worded from your note.
  const yours = all.filter((e) => e.source === "manual" && !used.has(e) && (e.factor === "software_interest" || e.factor === "operations"));
  if (yours.length) {
    const strength = yours.some((e) => e.category === "confirmed") ? "confirmed" : "observed";
    out.push({
      id: "from_your_notes",
      short: "an idea for how you work",
      title: "From your notes",
      problem: yours.map((e) => e.excerpt).join(" · "),
      idea: "a small tool built around how you work today",
      opening: "",
      scope: "Scope it on a discovery call.",
      evidence: yours,
      strength,
      rank: 95 + STRENGTH_BONUS[strength],
    });
  }
  return out.sort((a, b) => b.rank - a.rank);
}
