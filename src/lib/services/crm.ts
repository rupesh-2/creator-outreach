import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { env } from "@/lib/env";
import { EMAIL_MANUAL_MESSAGE, modes } from "@/lib/modes";
import { sendProblem } from "@/lib/outreach/clean";
import { unsubscribeUrl } from "@/lib/outreach/unsubscribe";
import { DEMO_EVENT, PRE_CONTACT_STATUSES, type Creator, type CreatorStatus, type Message } from "@/lib/types";
import { advanceStatus, setStatus } from "./creators";
import { getSettings } from "./settings";

export class OutreachBlocked extends Error {}

/**
 * Guard used before approving or sending anything:
 * - creator or their email is on the do-not-contact list
 * - creator is in a terminal "no" status
 * - an initial message was already sent (on any channel) → only follow-ups allowed
 */
export async function assertCanContact(db: SupabaseClient, ownerId: string, creator: Creator, kind: Message["kind"]) {
  if (creator.status === "do_not_contact" || creator.status === "lost")
    throw new OutreachBlocked(`@${creator.handle} is marked "${creator.status.replace(/_/g, " ")}".`);

  const or = [`and(platform.eq.${creator.platform},handle.eq."${creator.handle.toLowerCase()}")`];
  if (creator.business_email) or.push(`email.eq."${creator.business_email.toLowerCase()}"`);
  const { data: dnc } = await db.from("do_not_contact").select("id").eq("owner_id", ownerId).or(or.join(",")).limit(1);
  if (dnc?.length) throw new OutreachBlocked(`@${creator.handle} is on the do-not-contact list.`);

  if (kind === "follow_up") {
    const { count } = await db
      .from("messages")
      .select("id", { count: "exact", head: true })
      .eq("owner_id", ownerId)
      .eq("creator_id", creator.id)
      .eq("kind", "initial")
      .eq("state", "sent");
    if (!count) throw new OutreachBlocked("Send the first message before a follow-up.");
  }

  if (kind === "initial") {
    const { data: sent } = await db
      .from("messages")
      .select("id, channel, sent_at")
      .eq("owner_id", ownerId)
      .eq("creator_id", creator.id)
      .eq("kind", "initial")
      .eq("state", "sent")
      .limit(1);
    if (sent?.length) throw new OutreachBlocked(`An initial message was already sent to @${creator.handle} via ${sent[0].channel}. Send a follow-up instead.`);
  }
}

async function loadMessage(db: SupabaseClient, ownerId: string, messageId: string) {
  const { data: m } = await db.from("messages").select("*").eq("id", messageId).eq("owner_id", ownerId).single<Message>();
  if (!m) throw new Error("Message not found");
  const { data: c } = await db.from("creators").select("*").eq("id", m.creator_id).single<Creator>();
  if (!c) throw new Error("Creator not found");
  return { m, c };
}

export async function approveMessage(db: SupabaseClient, ownerId: string, messageId: string, body: string, subject?: string | null) {
  const { m, c } = await loadMessage(db, ownerId, messageId);
  await assertCanContact(db, ownerId, c, m.kind);
  const problem = sendProblem(`${subject ?? m.subject ?? ""}\n${body}`, c.platform);
  if (problem) throw new OutreachBlocked(`Not sent: ${problem}. Edit the draft in Message Generator, then try again.`);
  await db
    .from("messages")
    .update({ body, subject: subject ?? m.subject, state: "approved", approved_at: new Date().toISOString() })
    .eq("id", messageId)
    .eq("owner_id", ownerId);
  if (m.kind === "initial") await advanceStatus(db, ownerId, c.id, "ready_for_review");
  return { channel: m.channel, creatorId: c.id, hasEmail: !!c.business_email };
}

/** Unsubscribe links must work for the recipient: a localhost APP_URL doesn't, so fall back to reply-to-unsubscribe. */
export const isPublicUrl = (url: string) => !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:|\/|$)/i.test(url);
/**
 * Appends the signature unless the message already ends with it (e.g. it was pasted into the draft). A closing line
 * that is just the sender's name is replaced by the signature, so the name doesn't appear twice.
 */
export function withSignature(body: string, signature: string | null | undefined): string {
  const sig = (signature ?? "").replace(/\r\n/g, "\n").trim();
  const b = body.replace(/\r\n/g, "\n").trimEnd();
  if (!sig || b.endsWith(sig)) return b;
  const lines = b.split("\n");
  const words = (v: string) => v.toLowerCase().replace(/[^\p{L}\s'-]/gu, "").trim().split(/\s+/);
  const last = words(lines.at(-1)!);
  if (lines.length > 1 && last[0] && last.length <= 3 && last[0] === words(sig.split("\n")[0])[0]) {
    const rest = lines.slice(0, -1).join("\n").trimEnd();
    return `${rest}${rest.endsWith(",") ? "\n" : "\n\n"}${sig}`;
  }
  return `${b}\n\n${sig}`;
}

export const addressOf = (from: string) => from.match(/<([^>]+)>/)?.[1] ?? from.trim();

/** Opt-out line for emails without a working unsubscribe link (manual sends, or a local APP_URL). */
export const REPLY_TO_UNSUBSCRIBE = `If you'd rather not hear from me again, just reply "unsubscribe" and I won't email you again.`;

/** The exact text of a manually sent email: body, signature, opt-out line. Used for copy and mailto. */
export function manualEmailText(body: string, signature: string | null | undefined): string {
  return `${withSignature(body, signature)}\n\n—\n${REPLY_TO_UNSUBSCRIBE}`;
}

/** mailto: link that opens the user's own mail app with the email filled in (RFC 6068: %20 for spaces, CRLF line breaks). */
export function mailtoHref(to: string, subject: string | null | undefined, text: string): string {
  const enc = (v: string) => encodeURIComponent(v.replace(/\r?\n/g, "\r\n"));
  const params = [subject ? `subject=${enc(subject)}` : null, `body=${enc(text)}`].filter(Boolean).join("&");
  return `mailto:${encodeURIComponent(to).replace(/%40/g, "@")}?${params}`;
}

async function recordSent(db: SupabaseClient, ownerId: string, m: Message, c: Creator, sentBody: string, providerId?: string) {
  const now = new Date();
  await db
    .from("messages")
    .update({ state: "sent", sent_at: now.toISOString(), sent_body: sentBody, provider_message_id: providerId ?? null })
    .eq("id", m.id)
    .eq("owner_id", ownerId);
  // Default follow-up 5 days later unless one is already set in the future.
  const followUp = new Date(now.getTime() + 5 * 86_400_000).toISOString().slice(0, 10);
  await db
    .from("creators")
    .update({ last_contacted_at: now.toISOString(), ...(c.follow_up_at && c.follow_up_at > followUp ? {} : { follow_up_at: followUp }) })
    .eq("id", c.id);
  await db.from("contact_events").insert({ owner_id: ownerId, creator_id: c.id, type: "sent", message_id: m.id, body: `${m.kind} via ${m.channel}` });
  // One first message per creator: once it's out, retire the other channels' first-message drafts/approvals
  // so they don't sit in "Ready to send" only to be blocked by the duplicate-contact guard.
  if (m.kind === "initial")
    await db
      .from("messages")
      .update({ state: "discarded" })
      .eq("owner_id", ownerId)
      .eq("creator_id", c.id)
      .eq("kind", "initial")
      .in("state", ["draft", "approved"])
      .neq("id", m.id);
  if (c.status !== "contacted") {
    if (PRE_CONTACT_STATUSES.includes(c.status)) await setStatus(db, ownerId, c.id, "contacted", c.status);
  }
}

/** DMs are sent by the operator by hand; this records exactly what was sent. */
export async function markSentManually(db: SupabaseClient, ownerId: string, messageId: string, sentBody: string) {
  const { m, c } = await loadMessage(db, ownerId, messageId);
  if (m.state !== "approved") throw new OutreachBlocked("Approve the message before marking it sent.");
  await assertCanContact(db, ownerId, c, m.kind);
  await recordSent(db, ownerId, m, c, sentBody);
}

export async function sendApprovedEmail(db: SupabaseClient, ownerId: string, messageId: string) {
  const { m, c } = await loadMessage(db, ownerId, messageId);
  if (modes().email !== "resend") throw new OutreachBlocked(EMAIL_MANUAL_MESSAGE);
  if (m.channel !== "email") throw new Error("Not an email message");
  if (m.state !== "approved") throw new OutreachBlocked("Approve the email before sending.");
  if (!c.business_email) throw new OutreachBlocked("No public business email for this creator.");
  await assertCanContact(db, ownerId, c, m.kind);

  const key = env.resendKey();
  const from = env.emailFrom();
  if (!key || !from) throw new OutreachBlocked("Email sending isn't configured (RESEND_API_KEY / EMAIL_FROM).");

  const settings = await getSettings(db, ownerId);
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const { count } = await db
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("owner_id", ownerId)
    .eq("channel", "email")
    .eq("state", "sent")
    .gte("sent_at", since);
  if ((count ?? 0) >= settings.daily_email_limit)
    throw new OutreachBlocked(`Daily email limit reached (${settings.daily_email_limit} in the last 24h). Change it in Settings.`);

  const replyTo = settings.sender_email || addressOf(from);
  const publicUnsub = isPublicUrl(env.appUrl());
  const unsub = publicUnsub ? unsubscribeUrl(ownerId, c.id, c.business_email) : null;
  const body = withSignature(m.body, settings.email_signature);
  const text = unsub
    ? `${body}\n\n—\nIf you'd rather not hear from me again, click here and I won't email you again: ${unsub}`
    : `${body}\n\n—\n${REPLY_TO_UNSUBSCRIBE}`;
  let subject = m.subject ?? "Hello";
  if (m.kind === "follow_up" && !m.subject) {
    const { data: first } = await db
      .from("messages")
      .select("subject")
      .eq("creator_id", c.id)
      .eq("channel", "email")
      .eq("kind", "initial")
      .eq("state", "sent")
      .limit(1)
      .maybeSingle();
    subject = first?.subject ? `Re: ${first.subject}` : "Following up";
  }

  // Claim the message so a "Send now" click and the queued auto-send can't both send it. sent_at doubles as the
  // claim marker; a claim older than 10 minutes (a send that crashed mid-way) can be taken over.
  const staleClaim = new Date(Date.now() - 10 * 60_000).toISOString();
  const { data: claimed, error: claimError } = await db
    .from("messages")
    .update({ sent_at: new Date().toISOString() })
    .eq("id", m.id)
    .eq("owner_id", ownerId)
    .eq("state", "approved")
    .or(`sent_at.is.null,sent_at.lt."${staleClaim}"`)
    .select("id");
  if (claimError) throw claimError;
  if (!claimed?.length) throw new OutreachBlocked("This email is already being sent.");

  const resend = new Resend(key);
  const { data, error } = await resend.emails.send(
    {
      from,
      to: c.business_email,
      subject,
      text,
      replyTo,
      headers: unsub
        ? { "List-Unsubscribe": `<${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
        : { "List-Unsubscribe": `<mailto:${replyTo}?subject=unsubscribe>` },
    },
    // Resend drops a repeat of the same key (24h), so a retry after a lost response can't send twice.
    { idempotencyKey: `message-${m.id}` },
  );
  if (error) {
    await db.from("messages").update({ sent_at: null }).eq("id", m.id).eq("owner_id", ownerId).eq("state", "approved");
    throw new Error(`Email send failed: ${error.message}`);
  }
  await recordSent(db, ownerId, m, c, text, data?.id);
}

/** Record that you showed a lead their sample website yourself (call, WhatsApp…): contacted, with a follow-up in 5 days. */
export async function recordDemoShared(db: SupabaseClient, ownerId: string, creatorId: string, via: string) {
  const { data: c } = await db.from("creators").select("*").eq("id", creatorId).eq("owner_id", ownerId).single<Creator>();
  if (!c) throw new Error("Lead not found");
  // "reply" = only the do-not-contact and declined checks: a demo may follow an earlier email.
  await assertCanContact(db, ownerId, c, "reply");
  const now = new Date();
  const { error } = await db.from("contact_events").insert({ owner_id: ownerId, creator_id: c.id, type: "sent", body: `${DEMO_EVENT} ${via}` });
  if (error) throw error;
  const { error: updateError } = await db
    .from("creators")
    .update({ last_contacted_at: now.toISOString(), follow_up_at: new Date(now.getTime() + 5 * 86_400_000).toISOString().slice(0, 10) })
    .eq("id", c.id)
    .eq("owner_id", ownerId);
  if (updateError) throw updateError;
  // Their first contact has happened, so an unsent first-email draft no longer applies.
  await db.from("messages").update({ state: "discarded" }).eq("owner_id", ownerId).eq("creator_id", c.id).eq("kind", "initial").eq("state", "draft");
  if (PRE_CONTACT_STATUSES.includes(c.status)) await setStatus(db, ownerId, c.id, "contacted", c.status);
}

export async function logReply(
  db: SupabaseClient,
  ownerId: string,
  creatorId: string,
  input: { body: string; channel: Message["channel"]; sentiment: "positive" | "neutral" | "negative" },
) {
  const { data: msg } = await db
    .from("messages")
    .insert({ owner_id: ownerId, creator_id: creatorId, channel: input.channel, kind: "reply", state: "received", body: input.body, sent_at: new Date().toISOString() })
    .select("id")
    .single();
  await db.from("contact_events").insert({ owner_id: ownerId, creator_id: creatorId, type: "reply", message_id: msg?.id, sentiment: input.sentiment, body: input.body });
  const { data: c } = await db.from("creators").select("status").eq("id", creatorId).single();
  const to: CreatorStatus = input.sentiment === "positive" ? "interested" : input.sentiment === "negative" ? "lost" : "replied";
  const early: CreatorStatus[] = [...PRE_CONTACT_STATUSES, "contacted", "replied"];
  if (c && early.includes(c.status)) {
    await setStatus(db, ownerId, creatorId, to, c.status);
    if (to === "lost") await db.from("creators").update({ lost_reason: "Declined in reply" }).eq("id", creatorId).is("lost_reason", null);
  }
  // A reply clears the pending follow-up.
  await db.from("creators").update({ follow_up_at: null }).eq("id", creatorId);
}

export async function addToDoNotContact(db: SupabaseClient, ownerId: string, creator: Pick<Creator, "id" | "platform" | "handle" | "business_email">, reason: string) {
  const insert = async (row: Record<string, unknown>) => {
    const { error } = await db.from("do_not_contact").insert({ owner_id: ownerId, reason, ...row });
    if (error && error.code !== "23505") throw error; // 23505 = already listed
  };
  await insert({ platform: creator.platform, handle: creator.handle.toLowerCase() });
  if (creator.business_email) await insert({ email: creator.business_email.toLowerCase() });
  await setStatus(db, ownerId, creator.id, "do_not_contact", undefined, reason);
  await db.from("messages").update({ state: "discarded" }).eq("creator_id", creator.id).in("state", ["draft", "approved"]);
  await db.from("creators").update({ follow_up_at: null }).eq("id", creator.id);
}
