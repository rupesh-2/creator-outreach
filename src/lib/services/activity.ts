import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ACTIVE_STATUSES, type Creator, type CreatorStatus } from "@/lib/types";

export type JobStatus = "queued" | "running" | "done" | "failed";
/** A job's state as shown: "skipped" is a failure that needs no action (no email, outside target countries, cancelled). */
export type ItemState = JobStatus | "skipped" | "off";
export type StepState = "pending" | "waiting" | "running" | "done" | "failed" | "skipped";

export type JobType =
  | "apify_profiles"
  | "apify_hashtag"
  | "apify_maps"
  | "apify_youtube_search"
  | "apify_youtube_channels"
  | "analyze"
  | "outreach"
  | "send_email"
  | "fetch_web"
  | "review";

export interface JobRow {
  id: string;
  type: JobType;
  status: JobStatus;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  attempts: number;
  max_attempts: number;
  run_after: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export type LeadInfo = Pick<
  Creator,
  "id" | "handle" | "display_name" | "platform" | "status" | "business_email" | "opportunity_score" | "opportunity_priority" | "score" | "priority"
>;

/** Per-lead work, as of each lead's latest job of that kind. */
export const LEAD_WORK = ["research", "analysis", "draft", "review", "send"] as const;
export type LeadWork = (typeof LEAD_WORK)[number];
const WORK_TYPE: Record<LeadWork, JobType> = { research: "fetch_web", analysis: "analyze", draft: "outreach", review: "review", send: "send_email" };

export type RunLead = LeadInfo & { name: string; notes: Partial<Record<LeadWork, string>> } & Record<LeadWork, ItemState>;

export interface Step {
  label: string;
  state: StepState;
  detail: string;
  apifyRunId?: string;
  error?: string;
}

export interface Run {
  id: string;
  kind: "maps" | "youtube" | "social" | "background";
  title: string;
  subtitle: string | null;
  createdAt: string;
  state: StepState;
  steps: Step[];
  leads: RunLead[];
  next: string | null;
  /** Failed jobs worth retrying (not the skipped ones). */
  retryIds: string[];
  /** Queued or running jobs, for cancel. */
  pendingIds: string[];
}

export interface Activity {
  runs: Run[];
  totals: { waiting: number; running: number; done: number; failed: number; skipped: number; waitingOnApify: number };
  /** Errors that block whole job types until the user fixes config (e.g. a missing API key). */
  blockers: string[];
}

/** Failures that are expected outcomes, not problems: retrying would fail the same way. */
const SKIP = /^Skipped|No way to contact|Cancelled by you|outside (your )?target countr/i;
const MISSING_CONFIG = / is not set$/;

export function itemState(j: Pick<JobRow, "status" | "last_error">): ItemState {
  return j.status === "failed" && SKIP.test(j.last_error ?? "") ? "skipped" : j.status;
}

const leadName = (c: Pick<LeadInfo, "platform" | "display_name" | "handle">) => (c.platform === "google_maps" ? (c.display_name ?? c.handle) : `@${c.handle}`);
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const resultIds = (j: JobRow) => [...new Set(((j.result?.ids as string[] | undefined) ?? []).map(String))];

export async function getActivity(db: SupabaseClient): Promise<Activity> {
  const { data } = await db
    .from("jobs")
    .select("id, type, status, payload, result, attempts, max_attempts, run_after, last_error, created_at, updated_at")
    .order("created_at", { ascending: false })
    .limit(2000);
  const jobs = (data ?? []) as JobRow[];

  const leadIds = new Set<string>();
  for (const j of jobs) {
    for (const id of resultIds(j)) leadIds.add(id);
    if (j.payload.creatorId) leadIds.add(String(j.payload.creatorId));
  }
  const leads: LeadInfo[] = [];
  const all = [...leadIds];
  for (let i = 0; i < all.length; i += 200) {
    const { data: cs } = await db
      .from("creators")
      .select("id, handle, display_name, platform, status, business_email, opportunity_score, opportunity_priority, score, priority")
      .in("id", all.slice(i, i + 200));
    leads.push(...((cs ?? []) as LeadInfo[]));
  }
  return buildActivity(jobs, leads);
}

/** Pure: turns jobs (newest first) and the leads they touched into runs. */
export function buildActivity(jobs: JobRow[], leadRows: LeadInfo[]): Activity {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const hasParent = (j: JobRow) => !!j.payload.parentId && byId.has(String(j.payload.parentId));
  const children = new Map<string, JobRow[]>();
  for (const j of jobs.filter(hasParent)) {
    const parent = String(j.payload.parentId);
    children.set(parent, [...(children.get(parent) ?? []), j]);
  }
  const descendants = (j: JobRow): JobRow[] => (children.get(j.id) ?? []).flatMap((k) => [k, ...descendants(k)]);

  // Each lead's latest job of each kind (jobs are newest first, so the first one seen wins).
  const latest = new Map<string, Partial<Record<LeadWork, JobRow>>>();
  for (const j of jobs) {
    const work = LEAD_WORK.find((w) => WORK_TYPE[w] === j.type);
    if (!work || !j.payload.creatorId) continue;
    const id = String(j.payload.creatorId);
    const mine = latest.get(id) ?? {};
    mine[work] ??= j;
    latest.set(id, mine);
  }
  const info = new Map(leadRows.map((c) => [c.id, c]));
  const lead = (id: string): RunLead | null => {
    const c = info.get(id);
    if (!c) return null;
    const mine = latest.get(id) ?? {};
    const r = { ...c, name: leadName(c), notes: {} } as RunLead;
    for (const w of LEAD_WORK) {
      const j = mine[w];
      r[w] = j ? itemState(j) : "off";
      if (j?.last_error && j.status !== "done") r.notes[w] = j.last_error;
    }
    return r;
  };
  const leadsOf = (list: string[]) =>
    [...new Set(list)]
      .map(lead)
      .filter((c): c is RunLead => !!c)
      .sort((a, b) => (b.opportunity_score ?? b.score ?? -1) - (a.opportunity_score ?? a.score ?? -1));

  const runs: Run[] = [];
  const background: JobRow[] = [];
  for (const root of jobs.filter((j) => !hasParent(j))) {
    if (SCRAPERS.includes(root.type)) runs.push(scrapeRun(root, descendants(root), leadsOf));
    else background.push(root);
  }
  runs.push(...backgroundRuns(background, leadsOf));
  runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const totals = { waiting: 0, running: 0, done: 0, failed: 0, skipped: 0, waitingOnApify: 0 };
  for (const j of jobs) {
    const s = itemState(j);
    if (s === "queued") totals.waiting++;
    else if (s !== "off") totals[s]++;
    if (j.status === "queued" && j.payload.runId) totals.waitingOnApify++;
  }
  const blockers = [...new Set(jobs.filter((j) => j.status !== "done" && MISSING_CONFIG.test(j.last_error ?? "")).map((j) => j.last_error as string))];
  return { runs, totals, blockers };
}

// ───────────────────────── scraping runs ─────────────────────────

const SCRAPERS: JobType[] = ["apify_maps", "apify_youtube_search", "apify_youtube_channels", "apify_hashtag", "apify_profiles"];
/** Jobs whose result.ids are the leads a run collected. */
const COLLECTORS: JobType[] = ["apify_maps", "apify_profiles", "apify_youtube_channels"];

function scrapeRun(root: JobRow, desc: JobRow[], leadsOf: (ids: string[]) => RunLead[]): Run {
  const p = root.payload;
  const collectors = [root, ...desc].filter((j) => COLLECTORS.includes(j.type));
  const leads = leadsOf(collectors.flatMap(resultIds));
  const steps: Step[] = [];
  let kind: Run["kind"] = "social";
  let title: string;
  let subtitle: string | null = p.platform ? String(p.platform) : null;

  if (root.type === "apify_maps") {
    kind = "maps";
    title = `Google Maps: ${p.search ?? "businesses"}`;
    subtitle = p.location ? String(p.location) : null;
    steps.push(apifyStep("Find businesses on Google Maps", root, importDetail(root, "business", "businesses")));
  } else if (root.type === "apify_youtube_search") {
    kind = "youtube";
    const queries = (p.queries as string[] | undefined) ?? [];
    title = `YouTube: ${queries.slice(0, 2).join(", ")}${queries.length > 2 ? ` +${queries.length - 2} more` : ""}`;
    subtitle = null;
    const r = root.result as { found?: number; queuedForEnrichment?: number } | null;
    steps.push(apifyStep("Search YouTube videos", root, `Found ${plural(r?.found ?? 0, "channel")} · ${r?.queuedForEnrichment ?? 0} new to collect (you already have the rest)`));
    steps.push(collectStep("Collect channel details", root, desc.filter((j) => j.type === "apify_youtube_channels"), "channel"));
  } else if (root.type === "apify_hashtag") {
    const tags = (p.hashtags as string[] | undefined) ?? [];
    title = tags.map((t) => `#${t.replace(/^#+/, "")}`).join(" ");
    const r = root.result as { found?: number; queuedForEnrichment?: number } | null;
    steps.push(apifyStep("Scan hashtag posts", root, `Found ${plural(r?.found ?? 0, "author")} · ${r?.queuedForEnrichment ?? 0} new to collect`));
    steps.push(collectStep("Collect profiles", root, desc.filter((j) => j.type === "apify_profiles"), "profile"));
  } else {
    kind = root.type === "apify_youtube_channels" ? "youtube" : "social";
    const noun = kind === "youtube" ? "channel" : "profile";
    const list = (p.handles as string[] | undefined) ?? (p.channels as string[] | undefined) ?? [];
    title = `Collect ${plural(list.length, noun)}`;
    steps.push(apifyStep(kind === "youtube" ? "Collect channel details" : "Collect profiles", root, importDetail(root, noun)));
  }

  const collected = collectors.length > 0 && collectors.every((j) => j.status === "done");
  const searchDone = root.status === "done" && !collectors.length; // e.g. a YouTube search with nothing new
  if (!searchDone) steps.push(...leadSteps(leads, { collected, autoAnalyze: !!p.autoAnalyze }));

  const jobs = [root, ...desc];
  return finalize({
    id: root.id,
    kind,
    title,
    subtitle,
    createdAt: root.created_at,
    state: "pending",
    steps,
    leads,
    next: null,
    retryIds: jobs.filter((j) => itemState(j) === "failed").map((j) => j.id),
    pendingIds: jobs.filter((j) => j.status === "queued" || j.status === "running").map((j) => j.id),
  });
}

function importDetail(j: JobRow, noun: string, many = `${noun}s`): string {
  const r = j.result as { inserted?: number; updated?: number; skippedDnc?: number; skippedRegion?: number; failed?: unknown[] } | null;
  if (!r) return "Done.";
  return [
    `${plural(r.inserted ?? 0, `new ${noun}`, `new ${many}`)}, ${r.updated ?? 0} already in your list (refreshed)`,
    r.skippedDnc ? `${r.skippedDnc} on your do-not-contact list` : null,
    r.skippedRegion ? `${r.skippedRegion} outside your target countries` : null,
    r.failed?.length ? `${r.failed.length} couldn't be saved` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function apifyStep(label: string, j: JobRow, doneDetail: string): Step {
  const runId = j.payload.runId as string | undefined;
  const polls = Number(j.payload.polls ?? 0);
  const base = { label, apifyRunId: runId };
  const s = itemState(j);
  if (s === "done") return { ...base, state: "done", detail: doneDetail };
  if (s === "skipped") return { ...base, state: "skipped", detail: j.last_error ?? "Skipped." };
  if (s === "failed") return { ...base, state: "failed", detail: "Failed.", error: j.last_error ?? undefined };
  if (s === "running") return { ...base, state: "running", detail: "Checking now…" };
  const retry = j.last_error ? ` Last attempt: ${j.last_error}` : "";
  if (!runId) return { ...base, state: "pending", detail: `Waiting for the queue to run.${retry}` };
  return { ...base, state: "waiting", detail: `Scraping on Apify${polls ? ` (checked ${polls}×)` : ""}. Results are picked up automatically.${retry}` };
}

function collectStep(label: string, root: JobRow, jobs: JobRow[], noun: string): Step {
  if (!jobs.length)
    return root.status === "done" ? { label, state: "skipped", detail: `No new ${noun}s to collect.` } : { label, state: "pending", detail: "Starts when the search finishes." };
  const steps = jobs.map((j) => apifyStep(label, j, importDetail(j, noun)));
  if (steps.length === 1) return steps[0];
  const order: StepState[] = ["failed", "running", "waiting", "pending", "done", "skipped"];
  return { label, state: order.find((o) => steps.some((x) => x.state === o)) ?? "done", detail: steps.map((x) => x.detail).join(" | "), error: steps.find((x) => x.error)?.error };
}

const WORK_LABEL: Record<LeadWork, [label: string, verb: string]> = {
  research: ["Research websites", "researched"],
  analysis: ["AI analysis", "analysed"],
  draft: ["Draft messages", "drafted"],
  review: ["AI check of drafts", "checked"],
  send: ["Send emails", "sent"],
};

/** Follow-up work on the collected leads. Steps with nothing to show are left out. */
function leadSteps(leads: RunLead[], o: { collected: boolean; autoAnalyze: boolean }): Step[] {
  if (!o.collected) return [{ label: "Research and score the leads", state: "pending", detail: "Starts after the leads are collected." }];
  const steps: Step[] = [];
  for (const w of LEAD_WORK) {
    const touched = leads.filter((c) => c[w] !== "off");
    if (touched.length) steps.push(countStep(WORK_LABEL[w][0], WORK_LABEL[w][1], touched.map((c) => ({ state: c[w], note: c.notes[w] }))));
    else if (w === "analysis" && o.autoAnalyze && leads.length)
      steps.push({ label: WORK_LABEL[w][0], state: "skipped", detail: "None of these leads were queued (outside your target countries?)." });
  }
  return steps;
}

/** One step summarising many items: "12/15 researched · 2 waiting · 1 failed · 3 skipped (no email)". */
export function countStep(label: string, verb: string, items: { state: ItemState; note?: string }[]): Step {
  const c = { queued: 0, running: 0, done: 0, failed: 0, skipped: 0 };
  for (const x of items) if (x.state !== "off") c[x.state]++;
  const counted = c.queued + c.running + c.done + c.failed;
  const reasons = [...new Set(items.filter((x) => x.state === "skipped" && x.note).map((x) => shortReason(x.note!)))];
  const parts = [
    counted ? `${c.done}/${counted} ${verb}` : null,
    c.running ? `${c.running} running` : null,
    c.queued ? `${c.queued} waiting` : null,
    c.failed ? `${c.failed} failed` : null,
    c.skipped ? `${c.skipped} skipped${reasons.length ? ` (${reasons.join(", ")})` : ""}` : null,
  ].filter(Boolean);
  const state: StepState = c.running ? "running" : c.queued ? "waiting" : c.failed ? "failed" : c.done ? "done" : "skipped";
  return { label, state, detail: parts.join(" · "), error: items.find((x) => x.state === "failed" && x.note)?.note };
}

export function shortReason(note: string): string {
  if (/No way to contact/i.test(note)) return "no email";
  if (/target countr/i.test(note)) return "outside target countries";
  if (/Cancelled/i.test(note)) return "cancelled";
  return note.replace(/^Skipped:\s*/i, "").slice(0, 40);
}

// ───────────────────────── background jobs ─────────────────────────

const BACKGROUND: Partial<Record<JobType, { title: string; work: LeadWork }>> = {
  analyze: { title: "AI analysis", work: "analysis" },
  outreach: { title: "Draft messages", work: "draft" },
  review: { title: "AI check of drafts", work: "review" },
  fetch_web: { title: "Website research", work: "research" },
  send_email: { title: "Emails sent", work: "send" },
};

/** Jobs started by hand or by other work, grouped by kind and day instead of one card per minute. */
function backgroundRuns(jobs: JobRow[], leadsOf: (ids: string[]) => RunLead[]): Run[] {
  const groups = new Map<string, JobRow[]>();
  for (const j of jobs) {
    const key = `${j.type}:${j.created_at.slice(0, 10)}`;
    groups.set(key, [...(groups.get(key) ?? []), j]);
  }
  return [...groups.values()].map((g) => {
    const type = g[0].type;
    const def = BACKGROUND[type] ?? { title: type.replace(/_/g, " "), work: "analysis" as LeadWork };
    // The group's own outcome per lead (its latest job for that lead), not the lead's latest overall.
    const own = new Map<string, JobRow>();
    for (const j of g) if (j.payload.creatorId && !own.has(String(j.payload.creatorId))) own.set(String(j.payload.creatorId), j);
    const leads = leadsOf([...own.keys()]).map((c) => {
      const j = own.get(c.id)!;
      return { ...c, [def.work]: itemState(j), notes: { ...c.notes, [def.work]: j.status !== "done" ? (j.last_error ?? undefined) : undefined } } as RunLead;
    });
    const step = countStep(def.title, WORK_LABEL[def.work][1], [...own.values()].map((j) => ({ state: itemState(j), note: j.last_error ?? undefined })));
    const sent = type === "send_email";
    return finalize({
      id: g[g.length - 1].id,
      kind: "background",
      title: sent ? plural(own.size, "email") + " sent" : `${def.title}: ${plural(own.size, "lead")}`,
      subtitle: null,
      createdAt: g[0].created_at,
      state: "pending",
      steps: [step],
      leads,
      next: null,
      retryIds: g.filter((j) => itemState(j) === "failed").map((j) => j.id),
      pendingIds: g.filter((j) => j.status === "queued" || j.status === "running").map((j) => j.id),
    });
  });
}

// ───────────────────────── run state and next step ─────────────────────────

/** Where a finished run's leads stand now, and where to pick them up. */
export function leadSummary(leads: RunLead[]): string {
  const contacted = leads.filter((c) => c.send === "done" || ([...ACTIVE_STATUSES, "won", "lost"] as CreatorStatus[]).includes(c.status)).length;
  const waiting = leads.filter((c) => c.status === "ready_for_review" && c.business_email && c.send !== "done").length;
  const noEmail = leads.filter((c) => !c.business_email && c.status !== "do_not_contact").length;
  const parts = [
    contacted ? `${contacted} contacted` : null,
    waiting ? `${plural(waiting, "draft")} waiting for your approval in Message Generator` : null,
    noEmail ? `${noEmail} without an email (the promising ones are under “Needs contact info” in Message Generator)` : null,
  ].filter(Boolean);
  return parts.length ? `${parts.join(" · ")}.` : "Done. Review the leads below or in Discovery, then write messages for the best ones.";
}

function finalize(run: Run): Run {
  const active = run.steps.find((s) => s.state === "running" || s.state === "waiting") ?? (run.pendingIds.length ? run.steps.find((s) => s.state === "pending") : undefined);
  run.state = active
    ? active.state
    : run.steps.some((s) => s.state === "failed")
      ? "failed"
      : run.steps.length && run.steps.every((s) => s.state === "skipped")
        ? "skipped"
        : "done";

  const missing = run.steps.find((s) => MISSING_CONFIG.test(s.error ?? ""))?.error;
  if (missing) run.next = `${missing.replace(MISSING_CONFIG, "")} is missing. Add it to the environment, then click “Retry failed”.`;
  else if (run.state === "failed") run.next = "Something failed: see the error above. Fix it, then click “Retry failed”.";
  else if (run.state !== "done" || run.kind === "background" || !run.leads.length) run.next = null;
  else run.next = leadSummary(run.leads);
  return run;
}
