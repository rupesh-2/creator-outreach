import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { runJobs } from "@/lib/jobs/runner";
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
  const result = await runJobs(createAdminClient(), { budgetMs: 150_000, waitForDue: true });
  return NextResponse.json(result);
}
