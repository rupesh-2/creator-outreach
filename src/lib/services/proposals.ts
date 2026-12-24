import type { SupabaseClient } from "@supabase/supabase-js";
import { CREATOR_STATUSES, type CreatorStatus, type Proposal } from "@/lib/types";
import { setStatus } from "./creators";

/** Stages a sent proposal moves a lead forward from (never backwards, never out of won/lost/do-not-contact). */
const BEFORE_PROPOSAL = CREATOR_STATUSES.slice(0, CREATOR_STATUSES.indexOf("proposal_sent")) as readonly CreatorStatus[];

const MISSING_TABLE = /proposals/;
function check(error: { message: string } | null) {
  if (!error) return;
  if (MISSING_TABLE.test(error.message) && /does not exist|schema cache/.test(error.message))
    throw new Error("Proposals need migration 0009 (supabase/migrations/0009_proposals_goals.sql) applied first.");
  throw error;
}

async function lead(db: SupabaseClient, ownerId: string, creatorId: string) {
  const { data } = await db.from("creators").select("id, status").eq("id", creatorId).eq("owner_id", ownerId).maybeSingle<{ id: string; status: CreatorStatus }>();
  if (!data) throw new Error("Lead not found.");
  return data;
}

async function proposal(db: SupabaseClient, ownerId: string, id: string) {
  const { data, error } = await db.from("proposals").select("*").eq("id", id).eq("owner_id", ownerId).maybeSingle<Proposal>();
  check(error);
  if (!data) throw new Error("Proposal not found.");
  return data;
}

const event = (db: SupabaseClient, ownerId: string, creatorId: string, body: string) =>
  db.from("contact_events").insert({ owner_id: ownerId, creator_id: creatorId, type: "proposal", body });

const usd = (v: number | string) => `$${Number(v).toLocaleString("en", { maximumFractionDigits: 2 })}`;

/** Moving a lead to "proposal sent" when it's earlier in the pipeline; the expected value follows the latest proposal. */
async function onSent(db: SupabaseClient, ownerId: string, p: Pick<Proposal, "creator_id" | "amount_usd" | "title">) {
  const c = await lead(db, ownerId, p.creator_id);
  await db.from("creators").update({ expected_value_usd: Number(p.amount_usd) }).eq("id", c.id).eq("owner_id", ownerId);
  if (BEFORE_PROPOSAL.includes(c.status)) await setStatus(db, ownerId, c.id, "proposal_sent", c.status, `Proposal sent: ${p.title}`);
  await event(db, ownerId, c.id, `Proposal sent: ${p.title} (${usd(p.amount_usd)})`);
}

export async function createProposal(
  db: SupabaseClient,
  ownerId: string,
  creatorId: string,
  input: { title: string; scope: string | null; amount: number; send: boolean },
) {
  const c = await lead(db, ownerId, creatorId);
  if (c.status === "do_not_contact") throw new Error("This lead is on the do-not-contact list.");
  const now = new Date().toISOString();
  const { data, error } = await db
    .from("proposals")
    .insert({
      owner_id: ownerId,
      creator_id: creatorId,
      title: input.title,
      scope: input.scope,
      amount_usd: input.amount,
      status: input.send ? "sent" : "draft",
      sent_at: input.send ? now : null,
    })
    .select("*")
    .single<Proposal>();
  check(error);
  if (input.send) await onSent(db, ownerId, data!);
  else await db.from("creators").update({ expected_value_usd: input.amount }).eq("id", creatorId).eq("owner_id", ownerId);
  return data!;
}

export async function markProposalSent(db: SupabaseClient, ownerId: string, id: string) {
  const p = await proposal(db, ownerId, id);
  if (p.status !== "draft") throw new Error(`This proposal is already ${p.status}.`);
  const { error } = await db.from("proposals").update({ status: "sent", sent_at: new Date().toISOString() }).eq("id", id).eq("owner_id", ownerId);
  check(error);
  await onSent(db, ownerId, p);
}

/** Accepted: the lead is won at the proposal's amount; their other open proposals are withdrawn. */
export async function acceptProposal(db: SupabaseClient, ownerId: string, id: string) {
  const p = await proposal(db, ownerId, id);
  if (p.status !== "sent" && p.status !== "draft") throw new Error(`This proposal is already ${p.status}.`);
  const now = new Date().toISOString();
  const { error } = await db.from("proposals").update({ status: "accepted", decided_at: now, sent_at: p.sent_at ?? now }).eq("id", id).eq("owner_id", ownerId);
  check(error);
  await db
    .from("proposals")
    .update({ status: "withdrawn", decided_at: now })
    .eq("creator_id", p.creator_id)
    .eq("owner_id", ownerId)
    .in("status", ["draft", "sent"]);
  const c = await lead(db, ownerId, p.creator_id);
  await db.from("creators").update({ deal_value_usd: Number(p.amount_usd), lost_reason: null }).eq("id", c.id).eq("owner_id", ownerId);
  await setStatus(db, ownerId, c.id, "won", c.status, `Proposal accepted: ${p.title}`);
  await event(db, ownerId, c.id, `Proposal accepted: ${p.title} (${usd(p.amount_usd)})`);
}

/** Declined: record why. Optionally close the lead as lost with the same reason. */
export async function declineProposal(db: SupabaseClient, ownerId: string, id: string, reason: string | null, markLost: boolean) {
  const p = await proposal(db, ownerId, id);
  if (p.status !== "sent" && p.status !== "draft") throw new Error(`This proposal is already ${p.status}.`);
  const { error } = await db
    .from("proposals")
    .update({ status: "declined", decided_at: new Date().toISOString(), decline_reason: reason })
    .eq("id", id)
    .eq("owner_id", ownerId);
  check(error);
  await event(db, ownerId, p.creator_id, `Proposal declined: ${p.title}${reason ? ` (${reason})` : ""}`);
  if (markLost) {
    const c = await lead(db, ownerId, p.creator_id);
    if (c.status === "do_not_contact") return;
    await db.from("creators").update({ lost_reason: reason ?? "Proposal declined" }).eq("id", c.id).eq("owner_id", ownerId);
    await setStatus(db, ownerId, c.id, "lost", c.status, `Proposal declined: ${p.title}`);
  }
}

export async function withdrawProposal(db: SupabaseClient, ownerId: string, id: string) {
  const p = await proposal(db, ownerId, id);
  if (p.status !== "sent" && p.status !== "draft") throw new Error(`This proposal is already ${p.status}.`);
  const { error } = await db.from("proposals").update({ status: "withdrawn", decided_at: new Date().toISOString() }).eq("id", id).eq("owner_id", ownerId);
  check(error);
  await event(db, ownerId, p.creator_id, `Proposal withdrawn: ${p.title}`);
}
