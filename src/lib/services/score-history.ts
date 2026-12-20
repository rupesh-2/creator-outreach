import type { SupabaseClient } from "@supabase/supabase-js";

export { QUALITY_SCORE_VERSION } from "@/lib/scoring/score";

/** Audit trail: one score_history row per change of total or rules version. */
export async function recordScore(
  db: SupabaseClient,
  ownerId: string,
  creatorId: string,
  score: "quality" | "opportunity",
  version: number,
  total: number,
  breakdown: unknown,
) {
  const { error } = await db.from("score_history").insert({ owner_id: ownerId, creator_id: creatorId, score, version, total, breakdown });
  // Before migration 0006 the table doesn't exist: scoring must keep working, so history is best-effort.
  if (error && !/score_history/.test(error.message)) throw error;
}
