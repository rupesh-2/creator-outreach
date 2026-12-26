import { CheckCircle2, MinusCircle, XCircle } from "lucide-react";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { SubmitButton } from "@/components/submit-button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { integrations } from "@/lib/env";
import { dateTime } from "@/lib/format";
import { allowedEndpoints } from "@/lib/llm/providers/compatible";
import { allowedEmails, llmProviderAllowed, modes } from "@/lib/modes";
import { PLATFORM_LABELS, PLATFORMS } from "@/lib/types";
import { getSettings } from "@/lib/services/settings";
import { requireUser } from "@/lib/supabase/server";
import { OPPORTUNITY_FACTORS, QUALITY_FACTORS, resolveScoringConfig } from "@/lib/scoring/config";
import { addDncEntry, processQueue, saveScoringConfig, saveSettings } from "../actions";

const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

export default async function SettingsPage() {
  const { supabase, user } = await requireUser();
  const [s, { data: dnc }] = await Promise.all([
    getSettings(supabase, user.id),
    supabase.from("do_not_contact").select("*").order("created_at", { ascending: false }).limit(200),
  ]);
  const i = integrations();
  const m = modes();
  const invite = allowedEmails();
  // "off" = key present but switched off by the operating modes, so it can't spend anything.
  const llm = (id: string, configured: boolean): Status => (!configured ? "missing" : llmProviderAllowed(id, m) ? "on" : "off");
  const freeModels = allowedEndpoints().map(({ label, model }) => ({ label, model }));
  const freeCount = freeModels.length;
  const sc = resolveScoringConfig(s.scoring_config);

  return (
    <>
      <PageHeader title="Settings" description="Your sender details, scoring, AI and integrations." />
      <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
        <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Workspace</CardTitle>
          </CardHeader>
          <CardContent>
            <ActionForm action={saveSettings} className="grid gap-4 sm:grid-cols-2">
              <F label="Your first name (used in messages)">
                <Input name="sender_name" defaultValue={s.sender_name} />
              </F>
              <F label="Reply-to email">
                <Input name="sender_email" type="email" defaultValue={s.sender_email ?? ""} />
              </F>
              <div className="sm:col-span-2">
                <F label="Email signature (added to every email you send — not to DMs)">
                  <Textarea
                    name="email_signature"
                    rows={2}
                    defaultValue={s.email_signature ?? ""}
                    placeholder={"Rupesh\nhttps://bhandarirupesh.com.np/"}
                  />
                </F>
              </div>
              <div className="sm:col-span-2">
                <F label="About you (the AI uses only this — never invents credentials)">
                  <Textarea name="sender_bio" rows={3} defaultValue={s.sender_bio} />
                </F>
              </div>
              <div className="sm:col-span-2">
                <F label="Target niches (comma-separated keywords, used for niche relevance)">
                  <Input name="target_niches" defaultValue={s.target_niches.join(", ")} placeholder="fitness, meal prep, personal finance" />
                </F>
              </div>
              <div className="sm:col-span-2">
                <F label="Target countries (2-letter codes, e.g. US, AU). Only leads with a detected country in this list get automatic AI analysis and drafts (language alone doesn't count as location). Leave empty for everywhere.">
                  <Input name="target_countries" defaultValue={(s.target_countries ?? []).join(", ")} placeholder="US, AU" />
                </F>
              </div>
              <F label="Min followers">
                <Input name="min_followers" type="number" defaultValue={s.min_followers} />
              </F>
              <F label="Max followers">
                <Input name="max_followers" type="number" defaultValue={s.max_followers} />
              </F>
              <F label="Daily email send limit">
                <Input name="daily_email_limit" type="number" defaultValue={s.daily_email_limit} min={1} max={200} />
              </F>
              <F label="LLM provider">
                <NativeSelect name="llm_provider" defaultValue={s.llm_provider}>
                  <option value="free">Auto — every allowed provider, in order {freeCount ? `(${freeCount} configured)` : "(no keys yet)"}</option>
                  <option value="deepseek">DeepSeek (paid) {optionNote(llm("deepseek", i.deepseek))}</option>
                  <option value="cerebras">Cerebras (free) {optionNote(llm("cerebras", i.cerebras))}</option>
                  <option value="groq">Groq (free) {optionNote(llm("groq", i.groq))}</option>
                  <option value="gemini">Gemini (free) {optionNote(llm("gemini", i.gemini))}</option>
                  <option value="mistral">Mistral (free) {optionNote(llm("mistral", i.mistral))}</option>
                  <option value="nvidia">NVIDIA (free) {optionNote(llm("nvidia", i.nvidia))}</option>
                  <option value="openrouter">OpenRouter (free) {optionNote(llm("openrouter", i.openrouter))}</option>
                  <option value="custom">Custom OpenAI-compatible {optionNote(llm("custom", i.custom))}</option>
                  <option value="anthropic">Anthropic {optionNote(llm("anthropic", i.anthropic))}</option>
                  <option value="openai">OpenAI {optionNote(llm("openai", i.openai))}</option>
                </NativeSelect>
              </F>
              <p className="text-xs text-muted-foreground sm:col-span-2">
                The two model fields below apply to Anthropic and OpenAI only. Auto/OpenAI-compatible providers use their own model each:{" "}
                {freeModels.length ? freeModels.map((e) => `${e.label} → ${e.model}`).join(", ") : "add a key (see Integrations) to enable them"}. Override with{" "}
                <code>DEEPSEEK_MODEL</code>, <code>CEREBRAS_MODEL</code>, <code>GROQ_MODEL</code>, <code>GEMINI_MODEL</code>, <code>MISTRAL_MODEL</code>, <code>NVIDIA_MODEL</code> or <code>OPENROUTER_MODEL</code>.
              </p>
              <F label="Analysis model">
                <Input name="analysis_model" defaultValue={s.analysis_model} list="models" />
              </F>
              <F label="Outreach model">
                <Input name="outreach_model" defaultValue={s.outreach_model} list="models" />
              </F>
              <datalist id="models">
                <option value="claude-opus-5-5" />
                <option value="claude-sonnet-5-5" />
                <option value="claude-haiku-5-5" />
              </datalist>
              <fieldset className="space-y-3 rounded-lg border p-3 sm:col-span-2">
                <legend className="px-1 text-xs font-medium">Auto-draft</legend>
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="auto_draft" defaultChecked={s.auto_draft} className="mt-0.5" />
                  <span>
                    After AI analysis, draft outreach messages automatically for creators scoring at least the minimum below.
                    <span className="block text-xs text-muted-foreground">
                      Also keeps about 10 emails waiting on Overview by picking uncontacted leads that have an email, best first; lower scores and unknown countries are used when the good matches run out. Nothing is sent until you tick it. Skips creators already drafted or contacted.
                    </span>
                  </span>
                </label>
                <div className="grid gap-3 sm:grid-cols-3">
                  <F label="Minimum score">
                    <Input name="auto_draft_min_score" type="number" min={0} max={100} defaultValue={s.auto_draft_min_score} />
                  </F>
                  <F label="Collaboration angle">
                    <NativeSelect name="auto_draft_proposition" defaultValue={s.auto_draft_proposition}>
                      <option value="open">Open conversation (recommended first touch)</option>
                      <option value="mvp">Option A — custom MVP build</option>
                      <option value="partnership">Option B — partnership</option>
                    </NativeSelect>
                  </F>
                  <label className="flex items-center gap-2 self-end pb-2 text-sm">
                    <input type="checkbox" name="auto_draft_include_budget" defaultChecked={s.auto_draft_include_budget} /> Mention budget
                  </label>
                </div>
              </fieldset>
              <F label="Apify Google Maps actor">
                <Input name="apify_maps_actor" defaultValue={s.apify_maps_actor} />
              </F>
              <F label="Max results per Apify run">
                <Input name="apify_max_results" type="number" min={1} max={500} defaultValue={s.apify_max_results} />
              </F>
              <F label="Apify YouTube search actor">
                <Input name="apify_youtube_search_actor" defaultValue={s.apify_youtube_search_actor} />
              </F>
              <F label="Apify YouTube channel actor">
                <Input name="apify_youtube_channel_actor" defaultValue={s.apify_youtube_channel_actor} />
              </F>
              <input type="hidden" name="apify_instagram_actor" value={s.apify_instagram_actor} />
              <input type="hidden" name="apify_tiktok_actor" value={s.apify_tiktok_actor} />
              <div className="sm:col-span-2">
                <SubmitButton>Save settings</SubmitButton>
              </div>
            </ActionForm>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Scoring weights</CardTitle>
            <CardDescription>
              Points each factor can earn. Each score is the points earned ÷ the weights that apply to the lead × 100, so it stays 0–100 even if your
              weights don&apos;t add up to 100. A weight of 0 switches a factor off. Use “Rescore all” in Discovery after saving.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm action={saveScoringConfig} className="space-y-5">
              <fieldset className="grid gap-3 sm:grid-cols-2">
                <legend className="mb-2 text-sm font-medium">Software opportunity (sum {sum(sc.opportunity)})</legend>
                {OPPORTUNITY_FACTORS.map((f) => (
                  <F key={f.key} label={`${f.label} (default ${f.weight})`}>
                    <Input name={`opportunity.${f.key}`} type="number" min={0} max={100} step={1} required defaultValue={sc.opportunity[f.key]} />
                  </F>
                ))}
              </fieldset>
              <fieldset className="grid gap-3 sm:grid-cols-3">
                <legend className="mb-2 text-sm font-medium">Opportunity bands</legend>
                <F label="High opportunity ≥">
                  <Input name="thresholds.high" type="number" min={0} max={100} required defaultValue={sc.thresholds.high} />
                </F>
                <F label="Promising ≥">
                  <Input name="thresholds.promising" type="number" min={0} max={100} required defaultValue={sc.thresholds.promising} />
                </F>
                <F label="Needs research ≥ (qualifies)">
                  <Input name="thresholds.research" type="number" min={0} max={100} required defaultValue={sc.thresholds.research} />
                </F>
              </fieldset>
              <fieldset className="grid gap-3 sm:grid-cols-2">
                <legend className="mb-2 text-sm font-medium">Quality (sum {sum(sc.quality)})</legend>
                {QUALITY_FACTORS.map((f) => (
                  <F key={f.key} label={`${f.label} (default ${f.weight})`}>
                    <Input name={`quality.${f.key}`} type="number" min={0} max={100} step={1} required defaultValue={sc.quality[f.key]} />
                  </F>
                ))}
              </fieldset>
              <div className="flex flex-wrap items-center gap-4">
                <SubmitButton>Save weights</SubmitButton>
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  <input type="checkbox" name="reset" /> Reset to defaults instead
                </label>
              </div>
            </ActionForm>
          </CardContent>
        </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Operating mode</CardTitle>
              <CardDescription>Set with environment variables. Apify spends your Apify credit, capped per run by APIFY_MAX_USD_PER_RUN.</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
                <dt className="text-muted-foreground">AI</dt>
                <dd>
                  {m.ai === "disabled" ? "Off" : m.ai === "free" ? "Free providers only" : "Paid providers allowed"} <code className="text-[11px] text-muted-foreground">AI_MODE</code>
                </dd>
                <dt className="text-muted-foreground">Collection</dt>
                <dd>
                  {m.scraping === "manual" ? "Off: CSV / by hand only" : "Apify: Google Maps + YouTube"} <code className="text-[11px] text-muted-foreground">SCRAPING_MODE</code>
                </dd>
                <dt className="text-muted-foreground">Email</dt>
                <dd>
                  {m.email === "manual" ? "You send it (copy / mail app)" : "Sent by Resend"} <code className="text-[11px] text-muted-foreground">EMAIL_MODE</code>
                </dd>
                <dt className="text-muted-foreground">Paid services</dt>
                <dd>
                  {m.paid ? "Allowed" : "Blocked"} <code className="text-[11px] text-muted-foreground">PAID_INTEGRATIONS_ENABLED</code>
                </dd>
                <dt className="text-muted-foreground">Access</dt>
                <dd className={invite.length ? "" : "text-amber-700 dark:text-amber-400"}>
                  {invite.length ? `Invite-only (${invite.length})` : "Anyone can sign up — set ALLOWED_EMAILS"}
                </dd>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Integrations</CardTitle>
              <CardDescription>Keys live in server-side environment variables only.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="space-y-2 text-sm">
                {(
                  [
                    ["Anthropic (paid)", llm("anthropic", i.anthropic), "ANTHROPIC_API_KEY"],
                    ["OpenAI (paid)", llm("openai", i.openai), "OPENAI_API_KEY"],
                    ["DeepSeek (paid)", llm("deepseek", i.deepseek), "DEEPSEEK_API_KEY"],
                    ["Cerebras (free)", llm("cerebras", i.cerebras), "CEREBRAS_API_KEY"],
                    ["Groq (free)", llm("groq", i.groq), "GROQ_API_KEY"],
                    ["Gemini (free, trains on prompts)", llm("gemini", i.gemini), "GEMINI_API_KEY"],
                    ["Mistral (free, trains on prompts)", llm("mistral", i.mistral), "MISTRAL_API_KEY"],
                    ["NVIDIA (free)", llm("nvidia", i.nvidia), "NVIDIA_API_KEY"],
                    ["OpenRouter (free)", llm("openrouter", i.openrouter), "OPENROUTER_API_KEY"],
                    ["Custom / local model", llm("custom", i.custom), "LLM_BASE_URL + LLM_API_KEY + LLM_MODEL"],
                    ["Apify (Google Maps + YouTube)", i.apify ? "on" : i.apifyKey ? "off" : "missing", "APIFY_TOKEN"],
                    ["Resend (100 emails/day free)", i.resend ? "on" : i.resendKey ? "off" : "missing", "RESEND_API_KEY + EMAIL_FROM"],
                  ] as [string, Status, string][]
                ).map(([name, st, v]) => (
                  <li key={name} className="flex items-center gap-2">
                    {st === "on" ? (
                      <CheckCircle2 className="size-4 text-emerald-600" />
                    ) : st === "off" ? (
                      <MinusCircle className="size-4 text-amber-600" />
                    ) : (
                      <XCircle className="size-4 text-muted-foreground" />
                    )}
                    <span className="flex-1">{name}</span>
                    {st === "off" && <span className="text-[11px] text-muted-foreground">key set · switched off</span>}
                    {st === "missing" && <code className="text-[11px] text-muted-foreground">{v}</code>}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Do-not-contact list ({dnc?.length ?? 0})</CardTitle>
              <CardDescription>Permanent. Checked before every approval and send, and on import.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <ActionForm action={addDncEntry} className="space-y-2" resetOnSuccess>
                <div className="flex gap-2">
                  <NativeSelect name="platform" defaultValue="linkedin">
                    {PLATFORMS.map((p) => (
                      <option key={p} value={p}>
                        {PLATFORM_LABELS[p]}
                      </option>
                    ))}
                  </NativeSelect>
                  <Input name="handle" placeholder="@handle" />
                </div>
                <Input name="email" type="email" placeholder="or email" />
                <Input name="reason" placeholder="Reason" />
                <SubmitButton size="sm" variant="outline">
                  Add
                </SubmitButton>
              </ActionForm>
              <ul className="max-h-64 divide-y overflow-y-auto text-sm">
                {(dnc ?? []).map((d) => (
                  <li key={d.id} className="py-1.5">
                    {d.handle ? `${d.platform} @${d.handle}` : d.email}
                    <div className="text-xs text-muted-foreground">
                      {d.reason} · {dateTime(d.created_at)}
                    </div>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>

      <Card className="mt-6" id="jobs">
        <CardHeader className="flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base">Background jobs</CardTitle>
            <CardDescription>
              Processed by Vercel Cron (see vercel.json) or on demand. Progress, results and errors are on{" "}
              <Link href="/activity" className="underline">
                Activity
              </Link>
              .
            </CardDescription>
          </div>
          <ActionForm action={processQueue}>
            <SubmitButton size="sm" variant="outline" pendingText="Processing…">
              Process queue now
            </SubmitButton>
          </ActionForm>
        </CardHeader>
      </Card>
    </>
  );
}

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label className="text-xs">{label}</Label>
      {children}
    </div>
  );
}

type Status = "on" | "off" | "missing";
const optionNote = (st: Status) => (st === "on" ? "" : st === "off" ? "(switched off)" : "(key missing)");
