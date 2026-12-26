import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { runJobs, topUpDrafts } from "@/lib/jobs/runner";
import { createAdminClient } from "@/lib/supabase/admin";

export const maxDuration = 300;

// Vercel Cron sends `Authorization: Bearer $CRON_SECRET`.
export async function GET(req: NextRequest) {
  if (req.headers.get("authorization") !== `Bearer ${env.cronSecret()}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // Runs once a day (vercel.json). Stop claiming new work after 2.5 min: a batch in flight (LLM calls with
  // provider fallbacks) can take ~2 min more, and Vercel kills the function at 300s — which used to leave jobs
  // stuck as "running". Stale ones are reclaimed by claim_jobs anyway (migration 0005).
  const db = createAdminClient();
  // Write the day's drafts first, so Overview has emails waiting for a decision. A failure here must not stop the queue.
  let drafting = 0;
  try {
    const { data: owners, error } = await db.from("settings").select("owner_id").eq("auto_draft", true);
    if (error) throw error;
    for (const o of owners ?? []) drafting += await topUpDrafts(db, o.owner_id);
  } catch (e) {
    console.error("top-up", e);
  }
  const result = await runJobs(db, { budgetMs: 150_000, waitForDue: true });
  return NextResponse.json({ ...result, drafting });
}
