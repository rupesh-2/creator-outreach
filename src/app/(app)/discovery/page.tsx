import { Download, FileDown, Plus } from "lucide-react";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { OpportunityBadge, PriorityBadge, StatusBadge } from "@/components/badges";
import { NativeSelect } from "@/components/native-select";
import { Empty, PageHeader } from "@/components/page-header";
import { SubmitButton } from "@/components/submit-button";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { env, integrations } from "@/lib/env";
import { compact, date } from "@/lib/format";
import { creatorQuery, type CreatorFilters } from "@/lib/services/creator-query";
import { getSettings } from "@/lib/services/settings";
import { requireUser } from "@/lib/supabase/server";
import { CREATOR_STATUSES, LOCATION_CONFIDENCE_LABELS, PLATFORM_LABELS, PLATFORMS, STATUS_LABELS, type Creator } from "@/lib/types";
import { addCreatorManual, bulkAnalyze, importCsv, processQueue, queueMapsSearch, queueYoutubeSearch, rescoreAll } from "../actions";

const PAGE = 100;

export default async function DiscoveryPage({ searchParams }: PageProps<"/discovery">) {
  const f = (await searchParams) as CreatorFilters;
  const { supabase, user } = await requireUser();
  const page = Math.max(0, Number(f.page ?? 0));
  const settings = await getSettings(supabase, user.id);
  const targets = settings.target_countries ?? [];
  const maxResults = settings.apify_max_results ?? 100;
  const apifyCap = env.apifyMaxUsdPerRun();
  const tabCount = (contact: string) => creatorQuery(supabase, { ...f, contact }, "id", targets, true).then((r) => r.count ?? 0);
  const [{ data, count }, allCount, todoCount, doneCount] = await Promise.all([
    creatorQuery(supabase, f, "*", targets).range(page * PAGE, page * PAGE + PAGE - 1),
    tabCount(""),
    tabCount("todo"),
    tabCount("done"),
  ]);
  const creators = (data ?? []) as unknown as Creator[];
  const apify = integrations().apify;
  const qs = new URLSearchParams(Object.entries(f).filter(([k, v]) => v && k !== "page") as [string, string][]);

  return (
    <>
      <PageHeader title="Discovery" description="Find businesses and creators, then rank them by how much they need software.">
        <ActionForm action={rescoreAll}>
          <SubmitButton variant="ghost" size="sm" pendingText="Rescoring…">
            Rescore all
          </SubmitButton>
        </ActionForm>
        <Button variant="outline" size="sm" render={<a href={`/api/export/creators?${qs}`} />}>
          <Download className="size-4" /> Export CSV
        </Button>
      </PageHeader>

      <details open={allCount === 0} className="group/search mb-6 rounded-xl border bg-card">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-medium select-none">
          <Plus className="size-4 transition-transform group-open/search:rotate-45" />
          Find new leads
          <span className="font-normal text-muted-foreground">Google Maps, YouTube, CSV or by hand</span>
        </summary>
        <div className="border-t px-4 pt-3 pb-4">
          <Tabs defaultValue="maps">
            <TabsList className="h-auto flex-wrap">
              <TabsTrigger value="maps">Google Maps businesses</TabsTrigger>
              <TabsTrigger value="youtube">YouTube channels</TabsTrigger>
              <TabsTrigger value="csv">CSV import</TabsTrigger>
              <TabsTrigger value="manual">Add manually</TabsTrigger>
            </TabsList>

            <TabsContent value="maps" className="pt-4">
              {!apify && <ApifyMissing />}
              <ActionForm action={queueMapsSearch} className="grid gap-3 lg:grid-cols-[1fr_1fr_140px_auto]" resetOnSuccess>
                <Field label="Business type">
                  <Input name="search" placeholder="house cleaning service" required />
                </Field>
                <Field label="Locations (one per line, max 5)">
                  <Textarea name="locations" rows={2} placeholder={"Austin, TX, USA\nBrisbane, QLD, Australia"} required />
                </Field>
                <Field label="Results per location">
                  <Input name="max" type="number" defaultValue={50} min={1} max={maxResults} />
                </Field>
                <div className="flex flex-col justify-end gap-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="contacts" defaultChecked /> Find emails
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="noWebsite" /> No website only (Demo Sites)
                  </label>
                  <SubmitButton disabled={!apify}>Search Google Maps</SubmitButton>
                </div>
              </ActionForm>
              <p className="mt-2 text-xs text-muted-foreground">
                Try local trades (house cleaners, landscapers, painters, mobile detailers): an old or insecure website is a problem you can show them by email. Then filter by &ldquo;Ready to email: website problem&rdquo;. Cost is about $0.004 per business,
                plus $0.002 when &ldquo;Find emails&rdquo; reads their website. Each run stops at ${apifyCap} (APIFY_MAX_USD_PER_RUN). Closed businesses are skipped; websites are then checked for free to score the opportunity.
              </p>
              <QueueRunner />
            </TabsContent>

            <TabsContent value="youtube" className="pt-4">
              {!apify && <ApifyMissing />}
              <ActionForm action={queueYoutubeSearch} className="grid gap-3 lg:grid-cols-[1fr_160px_auto]" resetOnSuccess>
                <Field label="Searches (one per line, max 10)">
                  <Textarea name="queries" rows={2} placeholder={"online fitness coach\nhow I run my bakery business"} required />
                </Field>
                <Field label="Max new channels">
                  <Input name="maxChannels" type="number" defaultValue={25} min={1} max={Math.min(200, maxResults)} />
                </Field>
                <div className="flex flex-col justify-end gap-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="autoAnalyze" /> Auto-analyze
                  </label>
                  <SubmitButton disabled={!apify}>Search YouTube</SubmitButton>
                </div>
              </ActionForm>
              <p className="mt-2 text-xs text-muted-foreground">
                Searches videos (20 per search), then collects the channels you don&apos;t have yet with their 10 newest videos. Search for creators who sell something (courses, coaching, products), not
                general topics. Cost is about $0.004 per search result and $0.0013 per channel video.
              </p>
              <QueueRunner />
            </TabsContent>

            <TabsContent value="csv" className="pt-4">
              <ActionForm action={importCsv} className="flex flex-wrap items-end gap-3" resetOnSuccess>
                <div className="space-y-1.5">
                  <Label htmlFor="file">CSV file</Label>
                  <Input id="file" name="file" type="file" accept=".csv,text/csv" required className="max-w-xs" />
                </div>
                <SubmitButton pendingText="Importing…">Import</SubmitButton>
                <Button variant="link" size="sm" render={<a href="/api/export/template" />}>
                  <FileDown className="size-4" /> Download template
                </Button>
              </ActionForm>
              <p className="mt-2 text-xs text-muted-foreground">
                One row per creator, or one row per post (repeat platform + handle) to get per-video metrics. Re-importing updates existing creators and
                never overwrites CRM status or notes. Creators on the do-not-contact list are skipped.
              </p>
            </TabsContent>

            <TabsContent value="manual" className="pt-4">
              <ActionForm action={addCreatorManual} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" resetOnSuccess>
                <Field label="Platform">
                  <NativeSelect name="platform" required defaultValue="linkedin">
                    {PLATFORMS.map((p) => (
                      <option key={p} value={p}>
                        {PLATFORM_LABELS[p]}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
                <Field label="Handle *">
                  <Input name="handle" required placeholder="@handle" />
                </Field>
                <Field label="Display name">
                  <Input name="display_name" />
                </Field>
                <Field label="Followers">
                  <Input name="followers" placeholder="24k" />
                </Field>
                <Field label="Median views (recent)">
                  <Input name="median_views" placeholder="12k" />
                </Field>
                <Field label="Engagement rate">
                  <Input name="engagement_rate" placeholder="5.2%" />
                </Field>
                <Field label="Posts in last 30 days">
                  <Input name="posts_last_30d" type="number" min={0} />
                </Field>
                <Field label="Last posted">
                  <Input name="last_posted_at" type="date" />
                </Field>
                <Field label="Public business email">
                  <Input name="business_email" type="email" />
                </Field>
                <Field label="Profile link">
                  <Input name="external_url" type="url" />
                </Field>
                <Field label="Niche">
                  <Input name="niche" />
                </Field>
                <div className="sm:col-span-2 lg:col-span-4">
                  <Field label="Bio">
                    <Textarea name="bio" rows={2} />
                  </Field>
                </div>
                <div>
                  <SubmitButton>Add creator</SubmitButton>
                </div>
              </ActionForm>
            </TabsContent>

          </Tabs>
        </div>
      </details>

      <ContactTabs
        active={f.contact ?? ""}
        qs={qs}
        tabs={[
          { value: "", label: "All leads", count: allCount },
          { value: "todo", label: "To contact", count: todoCount },
          { value: "done", label: "Contacted", count: doneCount },
        ]}
      />

      <form className="mb-4 space-y-2" method="get">
        {f.contact && <input type="hidden" name="contact" value={f.contact} />}
        <div className="flex flex-wrap items-center gap-2">
          <Input name="q" defaultValue={f.q} placeholder="Search name, niche, bio…" className="w-64" />
          <NativeSelect name="ready" defaultValue={f.ready ?? ""}>
            <option value="">Any contact info</option>
            <option value="website">Ready to email: website problem</option>
            <option value="email">Ready to email: all</option>
          </NativeSelect>
          <NativeSelect name="opportunity" defaultValue={f.opportunity ?? ""}>
            <option value="">All opportunity levels</option>
            <option value="high">High opportunity (80+)</option>
            <option value="promising">Promising (65–79)</option>
            <option value="research">Needs research (50–64)</option>
            <option value="low">Low (&lt;50)</option>
            <option value="unscored">Not scored</option>
          </NativeSelect>
          <NativeSelect name="sort" defaultValue={f.sort ?? "score"}>
            <option value="opportunity">Sort: software opportunity</option>
            <option value="prospect">Sort: prospect (both scores)</option>
            <option value="score">Sort: quality / fit</option>
            <option value="recent">Sort: recently added</option>
            <option value="followers">Sort: followers</option>
            <option value="views">Sort: median views</option>
            <option value="engagement">Sort: engagement</option>
            <option value="last_post">Sort: last post</option>
          </NativeSelect>
          <Button type="submit" variant="secondary" size="sm">
            Apply
          </Button>
          <Link href={f.contact ? `/discovery?contact=${f.contact}` : "/discovery"} className="text-sm text-muted-foreground hover:underline">
            Reset
          </Link>
        </div>
        <details open={!!(f.platform || f.priority || f.country || f.status || f.dir === "asc")} className="group/more">
          <summary className="cursor-pointer list-none text-xs text-muted-foreground select-none hover:text-foreground">
            <span className="mr-1 inline-block transition-transform group-open/more:rotate-90">›</span>More filters
          </summary>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <NativeSelect name="platform" defaultValue={f.platform ?? ""}>
              <option value="">All sources</option>
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {PLATFORM_LABELS[p]}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect name="country" defaultValue={f.country ?? ""}>
              <option value="">All countries</option>
              {targets.length > 0 && <option value="target">In target countries ({targets.join(", ")})</option>}
              {["US", "AU", "CA", "GB", "NZ"].map((cc) => (
                <option key={cc} value={cc}>
                  {cc}
                </option>
              ))}
              <option value="unknown">Unknown</option>
            </NativeSelect>
            <NativeSelect name="status" defaultValue={f.status ?? ""}>
              <option value="">All statuses</option>
              {CREATOR_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {STATUS_LABELS[st]}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect name="priority" defaultValue={f.priority ?? ""}>
              <option value="">Any quality / fit</option>
              <option value="high">High (70+)</option>
              <option value="medium">Medium (55–69)</option>
              <option value="low">Low (&lt;55)</option>
              <option value="unscored">Unscored</option>
            </NativeSelect>
            <NativeSelect name="dir" defaultValue={f.dir ?? "desc"}>
              <option value="desc">Highest first</option>
              <option value="asc">Lowest first</option>
            </NativeSelect>
          </div>
        </details>
      </form>

      {creators.length ? (
        <ActionForm action={bulkAnalyze}>
          <div className="mb-2 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <span>
              {count} creator{count === 1 ? "" : "s"}
            </span>
            <SubmitButton size="sm" variant="outline">
              Queue AI analysis for selected
            </SubmitButton>
            <SubmitButton size="sm" variant="outline" name="do" value="research" title="Read their website / link-in-bio to find business evidence. No AI quota used.">
              Research websites for selected
            </SubmitButton>
          </div>
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="w-8 p-2" />
                  <th className="p-2">Lead</th>
                  <th className="p-2">Country</th>
                  <th className="p-2" title="Google rating and reviews (businesses), or followers and median views (creators)">
                    Reach
                  </th>
                  <th className="p-2" title="Software Opportunity Score: evidence of a business with problems software could solve">
                    Opportunity
                  </th>
                  <th className="p-2" title="Businesses: established, well rated, reachable. Creators: reach, engagement, consistency, niche fit.">
                    Fit
                  </th>
                  <th className="p-2">Status</th>
                  <th className="p-2">Contacted</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {creators.map((c) => (
                  <tr key={c.id} className="hover:bg-muted/30">
                    <td className="p-2">
                      <input type="checkbox" name="ids" value={c.id} aria-label={`Select @${c.handle}`} />
                    </td>
                    <td className="p-2">
                      <Link href={`/creators/${c.id}`} className="font-medium hover:underline">
                        {c.platform === "google_maps" ? c.display_name ?? c.handle : `@${c.handle}`}
                      </Link>
                      <div className="max-w-72 truncate text-xs text-muted-foreground">
                        {(c.platform === "google_maps"
                          ? [c.niche, c.business_email ?? (c.external_url ? "no email yet" : "no website")]
                          : [PLATFORM_LABELS[c.platform], c.display_name, c.business_email]
                        )
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </td>
                    <td className="p-2 text-xs whitespace-nowrap" title={c.country ? `${LOCATION_CONFIDENCE_LABELS[c.location_confidence ?? "possible"]}: ${c.country_evidence ?? "no detail"}` : "No location signal"}>
                      {c.country ? (
                        <span className={targets.length && !targets.includes(c.country) ? "text-muted-foreground" : "font-medium"}>
                          {c.country}
                          {c.location_confidence !== "confirmed" && c.location_confidence !== "strong" && <span className="font-normal text-muted-foreground">?</span>}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">{c.language === "en" ? "? · EN" : c.language === "other" ? "? · non-EN" : "?"}</span>
                      )}
                    </td>
                    <td className="p-2 text-xs whitespace-nowrap tabular-nums">
                      {c.platform === "google_maps" ? (
                        c.rating != null ? (
                          <>
                            {Number(c.rating).toFixed(1)}★ <span className="text-muted-foreground">· {compact(c.review_count)} reviews</span>
                          </>
                        ) : (
                          <span className="text-muted-foreground">no rating</span>
                        )
                      ) : (
                        <>
                          {compact(c.followers)} <span className="text-muted-foreground">followers · {compact(c.median_views)} views</span>
                        </>
                      )}
                    </td>
                    <td className="p-2">
                      <OpportunityBadge priority={c.opportunity_priority} score={c.opportunity_score} />
                    </td>
                    <td className="p-2">
                      <PriorityBadge priority={c.priority} score={c.score} />
                    </td>
                    <td className="p-2">
                      <StatusBadge status={c.status} />
                    </td>
                    <td className="p-2 text-xs whitespace-nowrap">
                      {c.last_contacted_at ? (
                        <span className="font-medium text-emerald-700 dark:text-emerald-400">✓ {date(c.last_contacted_at)}</span>
                      ) : (
                        <span className="text-muted-foreground">Not yet</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex gap-2">
            {page > 0 && (
              <Button variant="outline" size="sm" render={<Link href={`/discovery?${qs}&page=${page - 1}`} />}>
                Previous
              </Button>
            )}
            {(count ?? 0) > (page + 1) * PAGE && (
              <Button variant="outline" size="sm" render={<Link href={`/discovery?${qs}&page=${page + 1}`} />}>
                Next
              </Button>
            )}
          </div>
        </ActionForm>
      ) : (
        <Empty>No leads match. Run a Google Maps or YouTube search above to get started.</Empty>
      )}
    </>
  );
}

function ContactTabs({ active, qs, tabs }: { active: string; qs: URLSearchParams; tabs: { value: string; label: string; count: number }[] }) {
  return (
    <div className="mb-3 inline-flex rounded-lg border bg-muted/40 p-1 text-sm">
      {tabs.map((t) => {
        const params = new URLSearchParams(qs);
        params.delete("contact");
        if (t.value) params.set("contact", t.value);
        const on = active === t.value;
        return (
          <Link
            key={t.value || "all"}
            href={`/discovery${params.size ? `?${params}` : ""}`}
            className={`flex items-center gap-2 rounded-md px-3 py-1.5 transition-colors ${on ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
          >
            {t.label}
            <span className="rounded-full bg-muted-foreground/15 px-1.5 text-[11px] tabular-nums">{t.count}</span>
          </Link>
        );
      })}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label className="text-xs">{label}</Label>
      {children}
    </div>
  );
}

function ApifyMissing() {
  return (
    <Card className="mb-3 border-amber-300 bg-amber-50 dark:bg-amber-950/30">
      <CardHeader>
        <CardTitle className="text-sm">Apify isn&apos;t connected</CardTitle>
        <CardDescription>
          Set APIFY_TOKEN (Apify Console → Settings → API &amp; Integrations) in the environment and redeploy. If SCRAPING_MODE=manual is set, remove it.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

function QueueRunner() {
  return (
    <ActionForm action={processQueue} className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
      <span>
        Apify runs take a few minutes. Follow progress, results and errors on{" "}
        <Link href="/activity" className="underline">
          Activity
        </Link>
        . The queue runs once a day; to run it now,
      </span>
      <SubmitButton size="sm" variant="ghost" pendingText="Processing…">
        process queue now
      </SubmitButton>
    </ActionForm>
  );
}
