import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { truncate } from "@/lib/text";

/**
 * Fetches a creator's public website / link-in-bio page as plain text + links, for use as evidence.
 * Safety: http(s) only, public hosts only (re-checked on every redirect), robots.txt respected,
 * short timeout and size cap, no cookies or credentials sent.
 */

export interface WebPage {
  url: string;
  final_url: string | null;
  title: string | null;
  text: string | null;
  links: string[];
  status: "ok" | "blocked" | "error";
  error: string | null;
}

const UA = "CreatorOutreachBot/1.0 (+public business page research; contact via site owner)";
const TIMEOUT_MS = 8_000;
const MAX_BYTES = 600_000;
const MAX_TEXT = 8_000;
const MAX_REDIRECTS = 4;

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
  return v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80");
}

/** Throws unless the URL is http(s) and every address its host resolves to is public. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("only http(s) URLs");
  if (u.username || u.password) throw new Error("credentials in URL");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("private host");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error("private address");
  return u;
}

export function normalizeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  if (!t) return null;
  try {
    return new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`).toString();
  } catch {
    return null;
  }
}

async function robotsAllows(u: URL): Promise<boolean> {
  try {
    const res = await fetchSafe(new URL("/robots.txt", u).toString(), 4_000);
    if (!res.ok) return true;
    return robotsTxtAllows(await res.text(), u.pathname || "/");
  } catch {
    return true; // unreachable robots.txt = no restrictions stated
  }
}

/** Minimal robots.txt check for the "*" group: longest matching Allow/Disallow prefix wins. */
export function robotsTxtAllows(txt: string, path: string): boolean {
  let inStar = false;
  let best: { len: number; allow: boolean } | null = null;
  for (const line of txt.split(/\r?\n/)) {
    const l = line.replace(/#.*/, "").trim();
    const m = l.match(/^(user-agent|allow|disallow)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [, key, value] = m;
    if (key.toLowerCase() === "user-agent") inStar = value.trim() === "*";
    else if (inStar && value) {
      const rule = value.trim();
      if (path.startsWith(rule) && (!best || rule.length > best.len)) best = { len: rule.length, allow: key.toLowerCase() === "allow" };
    }
  }
  return best?.allow ?? true;
}

/** fetch() that re-validates every redirect target as a public URL. */
async function fetchSafe(url: string, timeout = TIMEOUT_MS): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(current);
    const res = await fetch(current, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
      headers: { "User-Agent": UA, Accept: "text/html,text/plain;q=0.9" },
    });
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current).toString();
      continue;
    }
    Object.defineProperty(res, "url", { value: current });
    return res;
  }
  throw new Error("too many redirects");
}

const decode = (s: string) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

/** Visible text, <title>, and absolute http(s) links from an HTML document. */
export function extractPage(html: string, baseUrl: string): { title: string | null; text: string; links: string[] } {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const meta = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)?.[1];
  const links = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const u = new URL(decode(m[1]), baseUrl);
      if (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "mailto:") links.add(u.toString());
    } catch {}
  }
  const body = html
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|p|div|li|h[1-6]|section|article|header|footer|tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const fullText = decode([meta, body].filter(Boolean).join("\n"))
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  const text = truncate(fullText, MAX_TEXT);
  return { title: title ? truncate(decode(title).replace(/\s+/g, " ").trim(), 200) : null, text, links: [...links].slice(0, 80) };
}

export async function fetchWebPage(rawUrl: string): Promise<WebPage> {
  const base: WebPage = { url: rawUrl, final_url: null, title: null, text: null, links: [], status: "error", error: null };
  const url = normalizeUrl(rawUrl);
  if (!url) return { ...base, error: "invalid URL" };
  try {
    const u = await assertPublicUrl(url);
    if (!(await robotsAllows(u))) return { ...base, status: "blocked", error: "disallowed by robots.txt" };
    const res = await fetchSafe(url);
    if (!res.ok) return { ...base, final_url: res.url, error: `HTTP ${res.status}` };
    const type = res.headers.get("content-type") ?? "";
    if (!/text\/html|text\/plain|application\/xhtml/i.test(type)) return { ...base, final_url: res.url, error: `unsupported content (${type || "unknown"})` };
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > MAX_BYTES * 4) return { ...base, final_url: res.url, error: "page too large" };
    const html = (await res.text()).slice(0, MAX_BYTES);
    const page = extractPage(html, res.url);
    // Link-in-bio pages are often mostly links: keep them if there are enough links to be useful evidence.
    if (page.text.length < 40 && page.links.length < 3) return { ...base, final_url: res.url, title: page.title, links: page.links, error: "no readable text (page may need JavaScript)" };
    return { ...base, final_url: res.url, ...page, status: "ok" };
  } catch (e) {
    return { ...base, error: truncate(String((e as Error).message ?? e), 200) };
  }
}
