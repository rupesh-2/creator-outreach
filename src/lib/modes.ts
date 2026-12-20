/**
 * Operating modes. Defaults: free AI providers only, Apify collection (paid from your Apify credit, capped per run), manual email.
 * Each switch is opt-in through environment variables, so a service can be turned on later without code changes.
 *
 *   AI_MODE=disabled | free | paid      (paid also needs PAID_INTEGRATIONS_ENABLED=true; otherwise it acts as free)
 *   SCRAPING_MODE=apify | manual        (apify = Google Maps + YouTube via Apify; manual = CSV / by hand only)
 *   EMAIL_MODE=manual | resend          (manual = copy / mailto, send from your own inbox)
 *   PAID_INTEGRATIONS_ENABLED=false     (master switch for anything that can charge money)
 *   AI_ALLOW_TRAINING_PROVIDERS=false   (Gemini / Mistral free tiers may train on prompts, which include prospect data)
 */
export type AiMode = "disabled" | "free" | "paid";
export type ScrapingMode = "manual" | "apify";
export type EmailMode = "manual" | "resend";

export interface Modes {
  paid: boolean;
  ai: AiMode;
  scraping: ScrapingMode;
  email: EmailMode;
  allowTrainingProviders: boolean;
}

type Env = Record<string, string | undefined>;
const flag = (v: string | undefined) => /^(1|true|yes|on)$/i.test((v ?? "").trim());
const pick = <T extends string>(v: string | undefined, allowed: readonly T[], fallback: T): T => {
  const s = (v ?? "").trim().toLowerCase() as T;
  return allowed.includes(s) ? s : fallback;
};

export function modes(env: Env = process.env): Modes {
  const paid = flag(env.PAID_INTEGRATIONS_ENABLED);
  const ai = pick(env.AI_MODE, ["disabled", "free", "paid"] as const, "free");
  return {
    paid,
    ai: ai === "paid" && !paid ? "free" : ai,
    scraping: pick(env.SCRAPING_MODE, ["manual", "apify"] as const, "apify"),
    email: pick(env.EMAIL_MODE, ["manual", "resend"] as const, "manual"),
    allowTrainingProviders: flag(env.AI_ALLOW_TRAINING_PROVIDERS),
  };
}

/** LLM providers that bill per use (no free tier). Usable only when AI_MODE=paid and the master switch is on. */
export const PAID_LLM_PROVIDERS = new Set(["anthropic", "openai", "deepseek"]);
/** Free tiers whose terms allow training on prompts. Excluded unless explicitly allowed. */
export const TRAINING_LLM_PROVIDERS = new Set(["gemini", "mistral"]);

/** Whether a provider / endpoint id may be called under the current modes. */
export function llmProviderAllowed(id: string, m: Modes = modes()): boolean {
  if (m.ai === "disabled") return false;
  if (PAID_LLM_PROVIDERS.has(id)) return m.ai === "paid";
  if (TRAINING_LLM_PROVIDERS.has(id)) return m.allowTrainingProviders;
  return true;
}

export const AI_DISABLED_MESSAGE =
  "AI is turned off (AI_MODE=disabled). Scoring, evidence and manual drafting still work. Set AI_MODE=free to use free providers.";
export const SCRAPING_DISABLED_MESSAGE = "Apify collection is off (SCRAPING_MODE=manual). Remove that setting to turn it back on.";
export const EMAIL_MANUAL_MESSAGE = "Email sending from the app is off (EMAIL_MODE=manual). Copy the email or open it in your mail app, send it, then mark it sent.";

/** Invite-only access. Empty ALLOWED_EMAILS = no restriction (logged as a warning by callers that care). */
export function allowedEmails(env: Env = process.env): string[] {
  return (env.ALLOWED_EMAILS ?? "")
    .split(/[\s,]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isEmailAllowed(email: string | null | undefined, env: Env = process.env): boolean {
  const list = allowedEmails(env);
  if (!list.length) return true;
  return !!email && list.includes(email.trim().toLowerCase());
}
