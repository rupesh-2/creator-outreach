import type { Creator } from "@/lib/types";

/** The public facts a sample website is built from. Nothing else is claimed on the page. */
export type DemoLead = Pick<Creator, "display_name" | "handle" | "niche" | "address" | "phone" | "rating" | "review_count" | "profile_url" | "collected_at">;

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;
const businessName = (c: Pick<DemoLead, "display_name" | "handle">) => c.display_name?.trim() || c.handle;

/** Suburb or city from a Google address: "…, Acacia Ridge QLD 4110, Australia" or "…, Austin, TX 78723, United States". */
export function localityOf(address: string | null): string | null {
  const parts = (address ?? "").split(",").map((p) => p.trim());
  for (const [i, p] of parts.entries()) {
    const au = p.match(/^(.+?)\s+(?:ACT|NSW|NT|QLD|SA|TAS|VIC|WA)\s+\d{4}$/);
    if (au) return au[1];
    if (i > 0 && /^[A-Z]{2}\s+\d{5}(?:-\d{4})?$/.test(p)) return parts[i - 1] || null;
  }
  return null;
}

/** WhatsApp link with the message filled in, or null when the number is a landline or not international. */
export function whatsappHref(phone: string | null, text: string): string | null {
  const digits = (phone ?? "").replace(/[^\d+]/g, "");
  if (!/^\+\d{8,15}$/.test(digits)) return null;
  if (digits.startsWith("+61") && !digits.startsWith("+614")) return null; // Australian mobiles start with 4
  return `https://wa.me/${digits.slice(1)}?text=${encodeURIComponent(text)}`;
}

export function demoMessage(c: DemoLead, senderName: string, url: string): string {
  return `Hi ${businessName(c)} team, I'm ${senderName}, a software engineer. I didn't see a website on your Google listing, so I made a sample one for you:\n${url}\n\nWould you like it? I can add your opening hours, prices and photos. If it's not for you, just say so and I won't message again.`;
}

export function callScript(c: DemoLead, senderName: string): string {
  return [
    `“Hi, is this ${businessName(c)}? My name is ${senderName}, I'm a software engineer.”`,
    "“I didn't see a website on your Google listing, so I made a sample one for your business. It's already done, you can look at it now.”",
    "“Can I send you the link? What's the best mobile number or email?”",
    "If yes: send the link while you're still talking, and ask what they'd change.",
    "If they already have a website or aren't interested: thank them and don't call again.",
  ].join("\n\n");
}

interface Theme {
  bg: string;
  ink: string;
  muted: string;
  accent: string;
  onAccent: string;
  line: string;
  font: string;
}
const BARBER: Theme = { bg: "#14110f", ink: "#f6efe6", muted: "#b9ab9a", accent: "#d9a45b", onAccent: "#1b1410", line: "#352c25", font: "Georgia,'Times New Roman',serif" };
const DENTAL: Theme = { bg: "#f7fbfb", ink: "#12333a", muted: "#55727a", accent: "#0f766e", onAccent: "#ffffff", line: "#d3e5e5", font: "'Avenir Next','Segoe UI',system-ui,sans-serif" };
const PLAIN: Theme = { bg: "#fbfaf7", ink: "#1f2328", muted: "#616872", accent: "#1d4ed8", onAccent: "#ffffff", line: "#e3e1da", font: "'Avenir Next','Segoe UI',system-ui,sans-serif" };
const themeFor = (niche: string | null) => (/barber|hair/i.test(niche ?? "") ? BARBER : /dent|orthodon/i.test(niche ?? "") ? DENTAL : PLAIN);

/**
 * A complete one-page sample site. It says at the top who made it and that it isn't the business's official site,
 * is kept out of search engines, and marks everything we don't know as a space for the owner to fill.
 */
export function renderDemo(c: DemoLead, sender: { name: string; email: string | null }): string {
  const t = themeFor(c.niche);
  const name = esc(businessName(c));
  const place = localityOf(c.address);
  const kind = [c.niche, place && `in ${place}`].filter(Boolean).join(" ");
  const who = esc(sender.name);
  const contact = sender.email
    ? `<a href="mailto:${esc(sender.email)}?subject=${encodeURIComponent(`Website for ${businessName(c)}`)}">Contact ${who}</a>`
    : "";
  const rating = c.rating != null && c.review_count ? { stars: Number(c.rating).toFixed(1), count: c.review_count.toLocaleString("en") } : null;
  const asOf = new Date(c.collected_at).toLocaleDateString("en", { month: "long", year: "numeric" });
  const maps = /^https:\/\//.test(c.profile_url) ? esc(c.profile_url) : null;
  const call = c.phone ? `<a class="btn" href="${esc(telHref(c.phone))}">Call ${esc(c.phone)}</a>` : "";
  const directions = maps ? `<a class="btn alt" href="${maps}" target="_blank" rel="noreferrer">Get directions</a>` : "";

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Sample website for ${name}</title>
<style>
*{box-sizing:border-box;margin:0}
body{background:${t.bg};color:${t.ink};font:17px/1.6 ${t.font};-webkit-font-smoothing:antialiased}
a{color:inherit}
.note{background:#fff4cc;color:#3d3000;font:14px/1.5 system-ui,sans-serif;padding:10px 20px;text-align:center}
.wrap{max-width:1040px;margin:0 auto;padding:0 24px}
.hero{padding:clamp(64px,13vw,150px) 0 clamp(48px,9vw,104px)}
.kind{color:${t.accent};font-size:18px;margin-bottom:14px}
h1{font-size:clamp(42px,9vw,98px);line-height:1.02;letter-spacing:-.02em;font-weight:700;max-width:14ch;overflow-wrap:break-word;text-wrap:balance}
.cta{display:flex;flex-wrap:wrap;gap:12px;margin-top:36px}
.btn{background:${t.accent};color:${t.onAccent};border:1px solid ${t.accent};padding:14px 24px;border-radius:6px;text-decoration:none;font-weight:700}
.alt{background:transparent;color:${t.ink};border-color:${t.muted}}
.btn:focus-visible,a:focus-visible{outline:3px solid ${t.accent};outline-offset:3px}
.rating{border-block:1px solid ${t.line};padding:28px 0;display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 18px}
.rating b{font-size:44px;line-height:1}
.muted{color:${t.muted}}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:48px;padding:72px 0}
h2{font-size:28px;line-height:1.2;margin-bottom:14px}
.blank{border:1px dashed ${t.muted};border-radius:6px;padding:18px;color:${t.muted}}
footer{border-top:1px solid ${t.line};padding:28px 0 48px;font-size:15px}
</style></head><body>
<div class="note">Sample design made by ${who} for ${name}. This is not the business's official website. ${contact}</div>
<main class="wrap">
<section class="hero">${kind ? `<p class="kind">${esc(kind)}</p>` : ""}<h1>${name}</h1><div class="cta">${call}${directions}</div></section>
${rating ? `<section class="rating"><b>${rating.stars} ★</b><span>from ${rating.count} Google reviews</span><span class="muted">as of ${asOf}</span></section>` : ""}
<section class="grid">
<div><h2>Services and prices</h2><p class="blank">Your price list goes here.</p></div>
<div><h2>Opening hours</h2><p class="blank">Your opening hours go here.</p></div>
<div><h2>Find us</h2>${c.address ? `<p>${esc(c.address)}</p>` : `<p class="blank">Your address goes here.</p>`}${c.phone ? `<p style="margin-top:10px"><a href="${esc(telHref(c.phone))}">${esc(c.phone)}</a></p>` : ""}</div>
</section>
</main>
<footer><div class="wrap muted">Sample by ${who}, using details from the public Google listing. ${contact}</div></footer>
</body></html>`;
}
