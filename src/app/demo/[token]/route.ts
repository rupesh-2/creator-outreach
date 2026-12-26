import type { NextRequest } from "next/server";
import { renderDemo, type DemoLead } from "@/lib/outreach/demo";
import { verifyDemoToken } from "@/lib/outreach/demo-link";
import { createAdminClient } from "@/lib/supabase/admin";

const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } });
const gone = () => html(`<!doctype html><title>Not available</title><p style="font:18px system-ui;margin:15vh auto;max-width:480px;padding:0 16px">This sample is no longer available.</p>`, 404);

/** Public sample website for one lead. The link stops working once they decline or opt out. */
export async function GET(_req: NextRequest, { params }: RouteContext<"/demo/[token]">) {
  const id = verifyDemoToken((await params).token);
  if (!id) return gone();
  const db = createAdminClient();
  const { data: c, error } = await db
    .from("creators")
    .select("owner_id, status, platform, display_name, handle, niche, address, phone, rating, review_count, profile_url, collected_at")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!c || c.platform !== "google_maps" || c.status === "do_not_contact" || c.status === "lost") return gone();
  const { data: s } = await db.from("settings").select("sender_name, sender_email").eq("owner_id", c.owner_id).maybeSingle();
  return html(renderDemo(c as DemoLead, { name: s?.sender_name?.trim() || "an independent software engineer", email: s?.sender_email ?? null }));
}
