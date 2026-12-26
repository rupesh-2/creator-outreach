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

interface Trade {
  kind: "barber" | "dental" | "plain";
  /** Example items only: the page labels them as examples until the owner gives their own list. */
  services: string[];
  customer: string;
  fonts: string;
  css: string;
}

const FONT = "https://fonts.googleapis.com/css2?display=swap&family=";
const BARBER: Trade = {
  kind: "barber",
  services: ["Haircut", "Skin fade", "Beard trim", "Kids' cut"],
  customer: "a barber",
  fonts: `${FONT}Barlow+Condensed:wght@700;800&family=Barlow:wght@400;600`,
  css: "--deep:#0e2a47;--deep2:#163a60;--on:#fff;--soft:#b9cbe0;--accent:#e0313f;--onaccent:#fff;--page:#fff;--ink:#0e2a47;--muted:#566a80;--line:#d5dfe9;--tint:#eaf1f8;--display:'Barlow Condensed',Impact,sans-serif;--body:Barlow,system-ui,sans-serif;--lead:.92;--case:uppercase;--track:-.01em",
};
const DENTAL: Trade = {
  kind: "dental",
  services: ["Check-up and clean", "Fillings", "Whitening", "Children's visits"],
  customer: "a dentist",
  fonts: `${FONT}Figtree:wght@400;600;800`,
  css: "--deep:#c9efe6;--deep2:#a9e2d5;--on:#0b3b3a;--soft:#2c5f5c;--accent:#0b5f5a;--onaccent:#fff;--page:#fff;--ink:#0b3b3a;--muted:#4f6f6d;--line:#d2e6e1;--tint:#effaf7;--display:Figtree,system-ui,sans-serif;--body:Figtree,system-ui,sans-serif;--lead:1;--case:none;--track:-.035em",
};
const PLAIN: Trade = {
  kind: "plain",
  services: ["Your main service", "Your second service", "Your third service", "Your fourth service"],
  customer: "a business like yours",
  fonts: `${FONT}Figtree:wght@400;600;800`,
  css: "--deep:#ffd84d;--deep2:#ffc81f;--on:#221d0b;--soft:#574b1c;--accent:#221d0b;--onaccent:#fff;--page:#fff;--ink:#221d0b;--muted:#6a6247;--line:#e8e0c4;--tint:#fff8dc;--display:Figtree,system-ui,sans-serif;--body:Figtree,system-ui,sans-serif;--lead:1;--case:none;--track:-.035em",
};
const tradeFor = (niche: string | null) => (/barber|hair/i.test(niche ?? "") ? BARBER : /dent|orthodon/i.test(niche ?? "") ? DENTAL : PLAIN);

/** Drawn, not photographed: we have no photos of the business and don't pretend to. */
const ART: Record<Trade["kind"], string> = {
  barber: `<div class="pole" aria-hidden="true"><i></i></div>`,
  dental: `<svg class="tooth" viewBox="0 0 200 220" aria-hidden="true"><path d="M100 38C78 14 22 12 16 66c-5 44 16 62 22 98 4 26 10 44 24 44 20 0 12-62 38-62s18 62 38 62c14 0 20-18 24-44 6-36 27-54 22-98C178 12 122 14 100 38Z" fill="#fff"/><path d="M44 62c4-16 16-22 30-20" fill="none" stroke="#a9e2d5" stroke-width="9" stroke-linecap="round"/></svg>`,
  plain: `<svg class="tooth" viewBox="0 0 220 200" aria-hidden="true"><path d="M26 84v104h168V84" fill="#fff"/><path d="M14 20h192l10 58a24 24 0 0 1-48 0 24 24 0 0 1-48 0 24 24 0 0 1-48 0 24 24 0 0 1-48 0Z" fill="#221d0b"/><path d="M48 112h58v44H48zM128 112h40v76h-40z" fill="#ffd84d"/></svg>`,
};
const MAP = `<svg class="map" viewBox="0 0 240 170" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="240" height="170" fill="var(--tint)"/><g stroke="var(--line)" stroke-width="12" fill="none"><path d="M-10 60 250 34M-10 132 250 112M62-10 88 180M168-10 190 180"/></g><path d="M120 116c-20-26-28-37-28-51a28 28 0 0 1 56 0c0 14-8 25-28 51Z" fill="var(--accent)"/><circle cx="120" cy="65" r="10" fill="#fff"/></svg>`;

/**
 * A complete one-page sample site, followed by a short section for the owner showing what it does on a customer's
 * phone. It says at the top who made it and that it isn't the business's official site, is kept out of search
 * engines, and marks everything we don't know as an example or a space for the owner to fill.
 */
export function renderDemo(c: DemoLead, sender: { name: string; email: string | null }): string {
  const t = tradeFor(c.niche);
  const raw = businessName(c);
  const name = esc(raw);
  const place = localityOf(c.address);
  const kind = esc([c.niche, place && `in ${place}`].filter(Boolean).join(" "));
  const who = esc(sender.name);
  const mail = sender.email ? `mailto:${esc(sender.email)}?subject=${encodeURIComponent(`Website for ${raw}`)}` : null;
  const rating = c.rating != null && c.review_count ? { stars: Number(c.rating).toFixed(1), count: c.review_count.toLocaleString("en") } : null;
  const asOf = new Date(c.collected_at).toLocaleDateString("en", { month: "long", year: "numeric" });
  const maps = /^https:\/\//.test(c.profile_url) ? esc(c.profile_url) : null;
  const tel = c.phone ? esc(telHref(c.phone)) : null;
  const phone = esc(c.phone ?? "");
  const address = esc(c.address ?? "");
  const size = raw.length > 26 ? " long" : "";
  const actions = `${tel ? `<a class="btn" href="${tel}">Call us</a>` : ""}${maps ? `<a class="btn alt" href="${maps}" target="_blank" rel="noreferrer">Get directions</a>` : ""}`;

  // Phone pictures are decoration: hidden from screen readers, with the caption beside them doing the explaining.
  const device = (screen: string) => `<div class="phone" aria-hidden="true"><div class="screen">${screen}</div></div>`;
  const home = `<div class="p-hero">${ART[t.kind]}<small>${kind}</small><b>${name}</b><span class="p-btn">Call us</span></div>${rating ? `<div class="p-row"><strong>${rating.stars} ★</strong> ${rating.count} reviews</div>` : ""}<div class="p-row">Services and prices</div><div class="p-row">Opening hours</div>`;
  const list = `<div class="p-bar">${name}</div><div class="p-pad"><h4>Services and prices</h4>${t.services.map((s) => `<p><span>${esc(s)}</span><i>your price</i></p>`).join("")}<h4>Opening hours</h4><p><span>Monday to Friday</span><i>your hours</i></p><p><span>Saturday</span><i>your hours</i></p></div>`;
  const find = `<div class="p-bar">${name}</div>${MAP}<div class="p-pad"><h4>Find us</h4><p class="p-addr">${address || "Your address"}</p><span class="p-btn">Get directions</span><span class="p-btn p-alt">Call us</span></div>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Sample website for ${name}</title>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${esc(t.fonts)}">
<style>
:root{${t.css}}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--page);color:var(--ink);font:18px/1.55 var(--body);-webkit-font-smoothing:antialiased;overflow-x:hidden}
a{color:inherit}
.note{background:#fff4cc;color:#3d3000;font:14px/1.45 system-ui,sans-serif;padding:9px 20px;text-align:center}
.wrap{max-width:1120px;margin:0 auto;padding:0 24px}
h1,h2{font-family:var(--display);font-weight:800;letter-spacing:var(--track);text-wrap:balance}
.hero{background:var(--deep);color:var(--on);position:relative}
.hero .wrap{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:72px;align-items:center;padding-top:72px;min-height:600px}
.words{padding-bottom:72px;position:relative}
.kind{font-size:21px;font-weight:600;color:var(--soft);margin-bottom:14px}
h1{font-size:clamp(56px,9.4vw,124px);line-height:var(--lead);text-transform:var(--case);overflow-wrap:break-word}
h1.long{font-size:clamp(42px,6.2vw,80px)}
.cta{display:flex;flex-wrap:wrap;gap:12px;margin-top:34px}
.btn{background:var(--accent);color:var(--onaccent);border:2px solid var(--accent);padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600}
.alt{background:transparent;color:inherit;border-color:currentColor}
.btn:hover{filter:brightness(1.1)}
a:focus-visible{outline:3px solid currentColor;outline-offset:3px;border-radius:4px}
.hero .phone{margin-bottom:-64px;justify-self:end}
.phone{width:280px;height:560px;flex:none;border:9px solid #14171c;border-radius:42px;background:#14171c;box-shadow:0 26px 50px -18px rgb(10 20 35/.5);overflow:hidden}
.screen{height:100%;border-radius:33px;overflow:hidden;background:#fff;color:var(--ink);font-size:14px;line-height:1.4}
.p-hero{background:var(--deep2);color:var(--on);padding:44px 20px 24px;position:relative;min-height:330px;display:flex;flex-direction:column;justify-content:flex-end;align-items:flex-start}
.p-hero small{font-size:14px;color:var(--soft)}
.p-hero b{font:800 35px/1 var(--display);text-transform:var(--case);letter-spacing:var(--track);margin:6px 0 16px;overflow-wrap:anywhere}
.p-btn{background:var(--accent);color:var(--onaccent);font-weight:600;padding:10px 20px;border-radius:7px;display:block;text-align:center}
.p-alt{background:transparent;color:var(--ink);box-shadow:inset 0 0 0 2px var(--line);margin-top:8px}
.p-row{padding:16px 20px;border-bottom:1px solid var(--line)}
.p-bar{background:var(--deep);color:var(--on);padding:36px 18px 13px;font:800 19px/1.1 var(--display);text-transform:var(--case);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.p-pad{padding:18px}
.p-pad h4{font-size:17px;margin-bottom:6px}
.p-pad p+h4{margin-top:22px}
.p-pad p{display:flex;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px solid var(--line)}
.p-pad p i{color:var(--muted);font-style:normal}
.p-pad .p-addr{border:0;margin-bottom:12px}
.map{display:block;width:100%;height:200px}
.pole{position:absolute;overflow:hidden;background:#fff}
.pole i{position:absolute;inset:-80px 0;background:repeating-linear-gradient(-45deg,#fff 0 14px,#e0313f 14px 28px,#fff 28px 42px,#2f6fb3 42px 56px);animation:turn 5s linear infinite}
@keyframes turn{to{transform:translateY(79.2px)}}
.p-hero .pole{top:0;right:22px;width:26px;height:118px;border-radius:0 0 13px 13px}
.tooth{position:absolute}
.p-hero .tooth{width:92px;right:18px;top:44px}
.rating{padding:52px 0 0;display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 16px}
.rating b{font:800 64px/1 var(--display)}
.rating span:first-of-type{font-size:22px;font-weight:600}
.muted{color:var(--muted)}
.info{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:72px;padding:76px 0 92px}
h2{font-size:clamp(34px,4.4vw,52px);line-height:1.04;margin-bottom:18px}
h3{font-size:21px;margin-bottom:6px}
.rows{list-style:none;margin-top:14px}
.rows li{display:flex;justify-content:space-between;gap:16px;padding:15px 0;border-bottom:1px solid var(--line);font-size:20px}
.rows span+span{color:var(--muted)}
.visit{background:var(--tint);border-radius:18px;overflow:hidden;align-self:start}
.visit div{padding:26px}
.visit p+p{margin-top:12px}
.visit h3{margin-top:24px}
.owner{background:var(--tint);padding:88px 0}
.owner .lede{max-width:60ch;font-size:20px}
.steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:36px;margin:52px 0 72px;list-style:none}
.steps li{display:flex;flex-direction:column;align-items:center}
.steps .text{margin-top:26px;max-width:290px}
.need{display:grid;grid-template-columns:1fr 1fr;gap:56px}
.need ul{padding-left:20px}
.need li{margin:7px 0}
.need .cta{margin-top:22px}
footer{padding:26px 0;font-size:15px}
.dock{display:none}
@media(max-width:860px){
.hero .wrap{display:block;min-height:0;padding-top:0}
.hero .phone{display:none}
.words{padding:124px 0 46px}
.hero.dental .words,.hero.plain .words{padding-top:150px}
.cta .btn{flex:1;text-align:center;padding-inline:14px}
.info,.need{grid-template-columns:minmax(0,1fr);gap:48px}
.info{padding:56px 0 64px}
.owner{padding:60px 0}
.steps{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;gap:20px;margin:34px -24px 48px;padding:0 24px 30px}
.steps li{flex:0 0 280px;scroll-snap-align:center}
.dock{display:flex;position:sticky;bottom:0;gap:10px;padding:10px 16px calc(10px + env(safe-area-inset-bottom));background:var(--page);border-top:1px solid var(--line);z-index:2}
.dock .btn{flex:1;text-align:center;padding:12px}
}
@media(min-width:861px){.words>.pole,.words>.tooth{display:none}}
.words>.pole{top:0;right:4px;width:34px;height:104px;border-radius:0 0 17px 17px}
.words>.tooth{width:104px;top:30px;left:0}
@media(prefers-reduced-motion:reduce){.pole i{animation:none}}
</style></head><body>
<div class="note">Sample design made by ${who} for ${name}. This is not the business's official website.</div>
<main>
<header class="hero ${t.kind}"><div class="wrap">
<div class="words">${ART[t.kind]}${kind ? `<p class="kind">${kind}</p>` : ""}<h1 class="${size.trim()}">${name}</h1><div class="cta">${actions}</div></div>
${device(home)}
</div></header>
<div class="wrap">
${rating ? `<section class="rating"><b>${rating.stars} ★</b><span>from ${rating.count} Google reviews</span><span class="muted">as of ${asOf}</span></section>` : ""}
<section class="info">
<div><h2>Services and prices</h2><p class="muted">Example list. Yours goes here.</p><ul class="rows">${t.services.map((s) => `<li><span>${esc(s)}</span><span>your price</span></li>`).join("")}</ul></div>
<div class="visit">${MAP}<div><h2>Visit us</h2><p>${address || "Your address goes here."}</p>${tel ? `<p><a href="${tel}">${phone}</a></p>` : ""}<h3>Opening hours</h3><p class="muted">Your opening hours go here.</p></div></div>
</section>
</div>
<section class="owner"><div class="wrap">
<h2>What this does for ${name}</h2>
<p class="lede">This part is for the owner, and won't be on the finished site. People often look for ${t.customer} on their phone, so the site is built for a phone first.</p>
<ol class="steps">
<li>${device(home)}<div class="text"><h3>They find you</h3><p>Your Google listing gets a Website button. One tap opens this page.</p></div></li>
<li>${device(list)}<div class="text"><h3>They get answers</h3><p>Prices and opening hours are there, so they don't have to ring to ask.</p></div></li>
<li>${device(find)}<div class="text"><h3>They come in</h3><p>One tap calls you or opens directions to your door.</p></div></li>
</ol>
<div class="need">
<div><h3>Try it on your phone</h3><p>Open this link on your phone. The Call and Directions buttons already work.</p></div>
<div><h3>To finish it, I need</h3><ul><li>your services and prices</li><li>your opening hours</li><li>a few photos</li></ul>${mail ? `<div class="cta"><a class="btn" href="${mail}">Email ${who}</a></div>` : ""}</div>
</div>
</div></section>
</main>
<footer><div class="wrap muted">Sample by ${who}, using details from the public Google listing.</div></footer>
<nav class="dock" aria-label="Quick actions">${actions}</nav>
</body></html>`;
}
