import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { PriorityBadge, StatusBadge } from "@/components/badges";
import { Empty, PageHeader, Stat } from "@/components/page-header";
import { QueueCard, SendingRow } from "@/components/send-queue";
import { SubmitButton } from "@/components/submit-button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { compact, date, money, pct } from "@/lib/format";
import { integrations } from "@/lib/env";
import { QUEUE_TARGET, buildSendQueue, leadName, type QueueRow } from "@/lib/outreach/queue";
import { funnel } from "@/lib/services/metrics";
import { getSettings } from "@/lib/services/settings";
import { requireUser } from "@/lib/supabase/server";
import { ACTIVE_STATUSES, PRE_CONTACT_STATUSES, type Creator } from "@/lib/types";
import { decide, undoSend, writeDrafts } from "./actions";

const LEAD = "handle, display_name, platform, business_email, status, score, country, niche, address, follow_up_at, last_contacted_at";

export default async function OverviewPage() {
  const { supabase, user } = await requireUser();
  const startOfDay = new Date();
  const startOfRequest = startOfDay.getTime();
  startOfDay.setHours(0, 0, 0, 0);
  const today = new Date().toISOString().slice(0, 10);

  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString();
  const [f, { count: todayCount }, { data: drafts, error: draftsError }, { data: approved }, { data: due }, { data: jobs }, settings, { data: wonMonth }] = await Promise.all([
    funnel(supabase, user.id),
    supabase.from("creators").select("id", { count: "exact", head: true }).gte("created_at", startOfDay.toISOString()),
    supabase
      .from("messages")
      .select(`id, creator_id, batch_id, channel, kind, subject, body, created_at, meta, creators!inner(${LEAD})`)
      .eq("state", "draft")
      .in("creators.status", [...PRE_CONTACT_STATUSES, "contacted"])
      .not("creators.business_email", "is", null)
      .order("created_at", { ascending: false })
      .limit(1000),
    supabase
      .from("messages")
      .select("id, approved_at, creators!inner(handle, display_name, platform)")
      .eq("state", "approved")
      .eq("channel", "email")
      .order("approved_at", { ascending: false })
      .limit(20),
    supabase
      .from("creators")
      .select("*")
      .lte("follow_up_at", today)
      .in("status", ACTIVE_STATUSES)
      .order("follow_up_at")
      .limit(6),
    supabase.from("jobs").select("type, status, creatorId:payload->>creatorId").in("status", ["queued", "running", "failed"]),
    getSettings(supabase, user.id),
    supabase.from("creators").select("deal_value_usd").eq("status", "won").gte("closed_at", monthStart),
  ]);
  if (draftsError) throw draftsError;
  const busy = (type: string) => (jobs ?? []).filter((j) => j.type === type && j.status !== "failed");
  const queue = buildSendQueue((drafts ?? []) as unknown as QueueRow[], today, new Set(busy("outreach").map((j) => String(j.creatorId))));
  const lists = [
    { title: "Not contacted yet", items: queue.filter((i) => i.kind === "initial"), empty: "No first emails waiting. Click “Write more now” and the AI will draft some." },
    { title: "Follow-ups due", items: queue.filter((i) => i.kind === "follow_up"), empty: "No follow-ups due." },
  ];
  const writing = new Set([...busy("outreach"), ...busy("analyze")].map((j) => j.creatorId)).size;
  const canSend = integrations().resend;
  const sending = ((approved ?? []) as unknown as { id: string; approved_at: string | null; creators: Pick<Creator, "platform" | "display_name" | "handle"> }[]).map((m) => {
    const recent = canSend && !!m.approved_at && startOfRequest - new Date(m.approved_at).getTime() < 120_000;
    return {
      id: m.id,
      lead: leadName(m.creators),
      sending: recent,
      note: recent ? "is sending now" : canSend ? "is approved but not sent yet (daily limit or a send problem)" : "is approved; send it from the Outreach Inbox",
    };
  });
  const clientGoal = settings.monthly_client_goal ?? 2;
  const revenueGoal = Number(settings.monthly_revenue_goal_usd ?? 1000);
  const wonRevenue = (wonMonth ?? []).reduce((a, w) => a + Number(w.deal_value_usd ?? 0), 0);
  const jobCounts = (jobs ?? []).reduce<Record<string, number>>((a, j) => ({ ...a, [j.status]: (a[j.status] ?? 0) + 1 }), {});

  return (
    <>
      <PageHeader title="Overview" description="The AI finds the lead, writes the email and checks it. You tick what gets sent." />
      <Card className="mb-6">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">Send these? ({queue.length})</CardTitle>
          {lists[0].items.length < QUEUE_TARGET && !writing && (
            <ActionForm action={writeDrafts}>
              <SubmitButton size="sm" variant="outline" pendingText="Picking leads…">
                Write more now
              </SubmitButton>
            </ActionForm>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {writing > 0 && <p className="text-sm text-muted-foreground">The AI is working on {writing} more. Refresh in a minute or two.</p>}
          {sending.length > 0 && (
            <ul className="divide-y rounded-lg border bg-muted/30">
              {sending.map((m) => (
                <SendingRow key={m.id} {...m} undo={undoSend} />
              ))}
            </ul>
          )}
          {lists.map(({ title, items, empty }) => (
            <section key={title} className="space-y-2">
              <h2 className="text-sm font-semibold">
                {title} ({items.length})
              </h2>
              {items.length ? (
                <ul className="divide-y rounded-lg border">
                  {items.slice(0, QUEUE_TARGET).map((item) => (
                    <QueueCard key={item.id} item={item} decide={decide} />
                  ))}
                </ul>
              ) : (
                <Empty>{empty}</Empty>
              )}
              {items.length > QUEUE_TARGET && <p className="text-xs text-muted-foreground">{items.length - QUEUE_TARGET} more appear as you decide on these.</p>}
            </section>
          ))}
        </CardContent>
      </Card>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Discovered" value={compact(f.discovered)} hint={`${todayCount ?? 0} today · target 50`} />
        <Stat label="Qualified" value={compact(f.qualified)} hint="Score ≥ 55" />
        <Stat label="Contacted" value={compact(f.contacted)} />
        <Stat label="Replies" value={compact(f.replied)} hint={`${pct(f.replyRate)} reply rate`} />
        <Stat label="Positive replies" value={compact(f.positive)} hint={`${pct(f.positiveRate)} of contacted`} />
        <Stat label="Meetings booked" value={compact(f.meetings)} />
        <Stat label="Clients won (all time)" value={compact(f.partnerships)} />
        <Stat label="Outreach conversion" value={pct(f.conversion)} hint="Won ÷ contacted" />
        <Stat
          label="This month"
          value={
            <Link href="/revenue" className="hover:underline">
              {(wonMonth ?? []).length} / {clientGoal} clients
            </Link>
          }
          hint={`${money(wonRevenue)} of ${money(revenueGoal)} revenue goal`}
        />
      </div>

      <div className="mt-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Follow-ups due</CardTitle>
          </CardHeader>
          <CardContent>
            {due?.length ? (
              <CreatorList creators={due as Creator[]} href={(c) => `/creators/${c.id}`} extra={(c) => `due ${date(c.follow_up_at)}`} />
            ) : (
              <Empty>Nothing due today.</Empty>
            )}
          </CardContent>
        </Card>
      </div>

      {(jobCounts.queued || jobCounts.running || jobCounts.failed) && (
        <p className="mt-4 text-sm text-muted-foreground">
          Background jobs: {jobCounts.queued ?? 0} queued, {jobCounts.running ?? 0} running, {jobCounts.failed ?? 0} failed —{" "}
          <Link className="underline" href="/activity">
            view queue
          </Link>
        </p>
      )}
    </>
  );
}

function CreatorList({ creators, href, extra }: { creators: Creator[]; href: (c: Creator) => string; extra?: (c: Creator) => string }) {
  return (
    <ul className="divide-y">
      {creators.map((c) => (
        <li key={c.id}>
          <Link href={href(c)} className="flex items-center gap-3 py-2 hover:bg-muted/50">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">@{c.handle}</div>
              <div className="text-xs text-muted-foreground">
                {c.platform} · {compact(c.followers)} followers {extra ? `· ${extra(c)}` : ""}
              </div>
            </div>
            <StatusBadge status={c.status} />
            <PriorityBadge priority={c.priority} score={c.score} />
          </Link>
        </li>
      ))}
    </ul>
  );
}
