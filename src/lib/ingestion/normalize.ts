import type { Platform } from "@/lib/types";
import type { RegionGuess } from "./region";

export interface NormalizedPost {
  external_id: string | null;
  url: string;
  caption: string | null;
  posted_at: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  is_video: boolean;
}

export interface NormalizedCreator {
  platform: Platform;
  handle: string;
  profile_url: string;
  display_name: string | null;
  bio: string | null;
  followers: number | null;
  following: number | null;
  total_posts: number | null;
  business_email: string | null;
  external_url: string | null;
  niche: string | null;
  posts: NormalizedPost[];
  /** Pre-aggregated metrics (e.g. from a CSV) used only when no posts are provided */
  provided?: {
    avg_views?: number | null;
    median_views?: number | null;
    engagement_rate?: number | null;
    posts_last_30d?: number | null;
    last_posted_at?: string | null;
  };
  /** Google Maps listing fields. Undefined for creators. */
  business?: {
    phone: string | null;
    address: string | null;
    rating: number | null;
    review_count: number | null;
    permanently_closed: boolean;
  };
  raw?: unknown;
  /** Detected country/language (Apify imports). Undefined = not detected, so existing values are kept. */
  region?: RegionGuess;
}

/** Path prefixes that are part of a handle on LinkedIn / YouTube ("in/jane-doe", "channel/UC…"). */
const PREFIXED = /^(in|company|school|channel|c|user)\/[^/?#]+/i;

/** Normalised handle: no @, lowercase, no query/fragment. Profile URLs on known platforms are parsed. */
export function cleanHandle(h: string): string {
  const t = h.trim();
  if (/:\/\//.test(t) || SOCIAL_HOSTS.some(([re]) => re.test(t.replace(/^(https?:\/\/)?(www\.|m\.)?/i, "").split(/[/?#]/)[0].toLowerCase()))) {
    const parsed = parseProfileUrl(t);
    if (parsed) return parsed.handle;
  }
  const bare = t.replace(/^@/, "");
  const prefixed = bare.match(PREFIXED)?.[0];
  return (prefixed ?? bare.replace(/[/?#].*$/, "")).toLowerCase();
}

export function profileUrl(platform: Platform, handle: string): string {
  switch (platform) {
    case "instagram":
      return `https://www.instagram.com/${handle}/`;
    case "tiktok":
      return `https://www.tiktok.com/@${handle}`;
    case "linkedin":
      return `https://www.linkedin.com/${handle.includes("/") ? handle : `in/${handle}`}/`;
    case "youtube":
      return handle.includes("/") ? `https://www.youtube.com/${handle}` : `https://www.youtube.com/@${handle}`;
    case "x":
      return `https://x.com/${handle}`;
    case "website":
      return `https://${handle}/`;
    case "google_maps":
      // Handles are the listing's numeric CID (lowercase-safe, unlike place ids).
      return `https://maps.google.com/?cid=${handle}`;
  }
}

export function parsePlatform(v: unknown): Platform | null {
  const s = String(v ?? "").trim().toLowerCase();
  if (s.startsWith("insta") || s === "ig") return "instagram";
  if (s.startsWith("tik") || s === "tt") return "tiktok";
  if (s.startsWith("linkedin") || s === "li") return "linkedin";
  if (s.startsWith("youtube") || s === "yt") return "youtube";
  if (s === "x" || s.startsWith("twitter") || s === "x.com") return "x";
  if (s.startsWith("google") || s === "maps" || s === "gmaps") return "google_maps";
  if (s === "web" || s.startsWith("website") || s === "site" || s === "business website") return "website";
  return null;
}

const SOCIAL_HOSTS: [RegExp, Exclude<Platform, "website">][] = [
  [/^([a-z]{2,3}\.)?linkedin\.com$/, "linkedin"],
  [/^(youtube\.com|youtu\.be)$/, "youtube"],
  [/^instagram\.com$/, "instagram"],
  [/^tiktok\.com$/, "tiktok"],
  [/^(x|twitter)\.com$/, "x"],
];
/** First path segments that are pages, not profiles. */
const RESERVED: Partial<Record<Platform, Set<string>>> = {
  instagram: new Set(["p", "reel", "reels", "explore", "stories", "accounts", "tv"]),
  x: new Set(["i", "home", "search", "hashtag", "explore", "intent", "share", "settings", "messages"]),
};

export interface ParsedProfile {
  platform: Platform;
  handle: string;
  profile_url: string;
}

/**
 * Turns a pasted URL into (platform, handle, profile URL). Any other http(s) site is a "website" lead keyed by its
 * domain. Returns null for text that isn't a URL or a URL that isn't a profile (e.g. a single post).
 */
export function parseProfileUrl(raw: string): ParsedProfile | null {
  const t = raw.trim();
  if (!t || /\s/.test(t)) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    return null;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname.includes(".")) return null;
  const host = u.hostname.toLowerCase().replace(/^(www\.|m\.|mobile\.)/, "");
  const segs = u.pathname.split("/").filter(Boolean).map((x) => decodeURIComponent(x));
  const platform = SOCIAL_HOSTS.find(([re]) => re.test(host))?.[1];

  if (!platform) {
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
    return { platform: "website", handle: host, profile_url: `https://${host}/` };
  }
  let handle: string | null = null;
  let url: string | null = null;
  const first = segs[0] ?? "";
  switch (platform) {
    case "linkedin":
      if (["in", "company", "school"].includes(first.toLowerCase()) && segs[1]) handle = `${first.toLowerCase()}/${segs[1]}`;
      break;
    case "youtube":
      if (first.startsWith("@")) handle = first.slice(1);
      else if (["channel", "c", "user"].includes(first.toLowerCase()) && segs[1]) {
        handle = `${first.toLowerCase()}/${segs[1]}`;
        url = `https://www.youtube.com/${first.toLowerCase()}/${segs[1]}`; // channel ids are case-sensitive
      }
      break;
    case "tiktok":
      if (first.startsWith("@")) handle = first.slice(1);
      break;
    case "instagram":
    case "x":
      if (first && !RESERVED[platform]?.has(first.toLowerCase())) handle = first;
      break;
  }
  if (!handle) return null;
  handle = handle.toLowerCase();
  return { platform, handle, profile_url: url ?? profileUrl(platform, handle) };
}

/** Parse "12.5k", "1,200", "1.2M", 1200 → number. */
export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v).trim().toLowerCase().replace(/,/g, "");
  const m = s.match(/^(-?\d+(?:\.\d+)?)\s*([kmb])?$/);
  if (!m) return null;
  const mult = m[2] === "k" ? 1e3 : m[2] === "m" ? 1e6 : m[2] === "b" ? 1e9 : 1;
  return Math.round(parseFloat(m[1]) * mult);
}

/** Accepts "4.5%", "4.5", "0.045" → 0.045 */
export function rate(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v).trim();
  const n = parseFloat(s.replace("%", ""));
  if (!Number.isFinite(n)) return null;
  return s.includes("%") || n > 1 ? n / 100 : n;
}

export function isoDate(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  // unix seconds
  if (typeof v === "number" || /^\d{9,11}$/.test(String(v))) {
    const n = Number(v);
    return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  }
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
export function extractEmail(...sources: (string | null | undefined)[]): string | null {
  for (const s of sources) {
    const m = s?.match(EMAIL_RE);
    if (m) return m[0].toLowerCase();
  }
  return null;
}

export const str = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
};
