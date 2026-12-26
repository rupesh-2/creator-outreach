import Link from "next/link";
import { StatusBadge } from "@/components/badges";
import { DemoActions } from "@/components/demo-actions";
import { Empty, PageHeader } from "@/components/page-header";
import { env } from "@/lib/env";
import { compact, date } from "@/lib/format";
import { demoUrl } from "@/lib/outreach/demo-link";
import { isPublicUrl } from "@/lib/services/crm";
import { getSettings } from "@/lib/services/settings";
import { requireUser } from "@/lib/supabase/server";
import { DEMO_EVENT, PRE_CONTACT_STATUSES, type Creator, type CreatorStatus } from "@/lib/types";

const NO_REPLY: CreatorStatus[] = [...PRE_CONTACT_STATUSES, "contacted"];

export default async function DemosPage() {
  const { supabase, user } = await requireUser();
  const [settings, { data: leads, error }, { data: shared }] = await Promise.all([
    getSettings(supabase, user.id),
    supabase
      .from("creators")
      .select("*")
      .eq("platform", "google_maps")
      .in("status", PRE_CONTACT_STATUSES)
      .is("external_url", null)
      .is("last_contacted_at", null)
      .not("phone", "is", null)
      .eq("permanently_closed", false)
      .order("review_count", { ascending: false, nullsFirst: false })
      .limit(100),
    supabase
      .from("contact_events")
      .select("creator_id, body, occurred_at, creators!inner(display_name, handle, status)")
      .eq("type", "sent")
      .like("body", `${DEMO_EVENT}%`)
      .order("occurred_at", { ascending: false })
      .limit(500),
  ]);
  if (error) throw error;
  const todo = (leads ?? []) as Creator[];
  // One row per business, latest contact first.
  const seen = new Set<string>();
  const done = ((shared ?? []) as unknown as { creator_id: string; body: string; occurred_at: string; creators: Pick<Creator, "display_name" | "handle" | "status"> }[]).filter(
    (e) => !seen.has(e.creator_id) && seen.add(e.creator_id),
  );
  const replied = done.filter((e) => !NO_REPLY.includes(e.creators.status)).length;
  const sender = settings.sender_name?.trim() || "[your name]";

  return (
    <>
      <PageHeader title="Demo Sites" description="Businesses with no website on Google. Each one has a sample site ready: show it to them by phone or WhatsApp." />
      {!isPublicUrl(env.appUrl()) && (
        <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          These links only work on this computer. Use the live site to copy links for businesses.
        </p>
      )}
      <h2 className="mb-2 text-sm font-semibold">To contact ({todo.length})</h2>
      {todo.length ? (
        <ul className="divide-y rounded-xl border">
          {todo.map((c) => (
            <li key={c.id} className="space-y-2 p-4">
              <div>
                <Link href={`/creators/${c.id}`} className="font-medium hover:underline">
                  {c.display_name ?? c.handle}
                </Link>
                <div className="text-xs text-muted-foreground">
                  {[c.niche, c.rating != null && `${Number(c.rating).toFixed(1)}★`, `${compact(c.review_count)} reviews`, c.address].filter(Boolean).join(" · ")}
                </div>
              </div>
              <DemoActions lead={c} url={demoUrl(c.id)} senderName={sender} />
            </li>
          ))}
        </ul>
      ) : (
        <Empty>No businesses without a website left. Search for more on Google Maps in Discovery.</Empty>
      )}

      <h2 className="mt-8 mb-2 text-sm font-semibold">
        Shown a demo ({done.length}) · {replied} replied
      </h2>
      {done.length ? (
        <ul className="divide-y rounded-xl border">
          {done.map((e) => (
            <li key={e.creator_id}>
              <Link href={`/creators/${e.creator_id}`} className="flex items-center gap-3 p-3 text-sm hover:bg-muted/40">
                <span className="min-w-0 flex-1 truncate font-medium">{e.creators.display_name ?? e.creators.handle}</span>
                <span className="text-xs text-muted-foreground">
                  {e.body.slice(DEMO_EVENT.length).trim()} · {date(e.occurred_at)}
                </span>
                <StatusBadge status={e.creators.status} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Empty>Nobody yet. Click “I contacted them” after each call or message, and log replies on the lead page.</Empty>
      )}
    </>
  );
}
