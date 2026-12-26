/**
 * Apify adapter. Only use actors whose collection method you have checked is
 * permitted for your use. We collect public profile + post metrics only, store
 * the run id as provenance, and never send credentials or log in as a user.
 *
 * Actor output shapes vary between actors/versions, so normalisers read several
 * candidate field names and keep the raw item for auditing.
 */
import type { Platform } from "@/lib/types";
import { cleanHandle, extractEmail, isoDate, num, profileUrl, str, type NormalizedCreator, type NormalizedPost } from "./normalize";
import { inferRegion } from "./region";
import { truncate } from "@/lib/text";

const API = "https://api.apify.com/v2";

type Item = Record<string, unknown>;
const pick = (o: Item | undefined, ...keys: string[]) => {
  for (const k of keys) if (o && o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};

function actorPath(actorId: string) {
  return actorId.replace("/", "~");
}

/**
 * Start a run. `maxChargeUsd` makes Apify stop a pay-per-result actor once it has charged that much,
 * so a broad search can't drain the account's credit.
 */
export async function startActorRun(token: string, actorId: string, input: unknown, maxChargeUsd?: number): Promise<{ runId: string; datasetId: string }> {
  const qs = maxChargeUsd && maxChargeUsd > 0 ? `?maxTotalChargeUsd=${maxChargeUsd}` : "";
  const res = await fetch(`${API}/acts/${actorPath(actorId)}/runs${qs}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`Apify start failed ${res.status}: ${truncate(await res.text(), 300)}`);
  const { data } = (await res.json()) as { data: { id: string; defaultDatasetId: string } };
  return { runId: data.id, datasetId: data.defaultDatasetId };
}

export async function getRun(token: string, runId: string): Promise<{ status: string; datasetId: string; usageUsd: number | null }> {
  const res = await fetch(`${API}/actor-runs/${runId}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Apify run lookup failed ${res.status}`);
  const { data } = (await res.json()) as { data: { status: string; defaultDatasetId: string; usageTotalUsd?: number } };
  return { status: data.status, datasetId: data.defaultDatasetId, usageUsd: data.usageTotalUsd ?? null };
}

export async function getDatasetItems(token: string, datasetId: string, limit = 2000): Promise<Item[]> {
  const res = await fetch(`${API}/datasets/${datasetId}/items?clean=true&limit=${limit}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Apify dataset fetch failed ${res.status}`);
  return (await res.json()) as Item[];
}

// ───────────────────────── inputs ─────────────────────────

export function profileInput(platform: Platform, handles: string[], postsPerProfile = 12) {
  return platform === "instagram"
    ? { usernames: handles, resultsLimit: postsPerProfile }
    : { profiles: handles, resultsPerPage: postsPerProfile, shouldDownloadVideos: false, shouldDownloadCovers: false };
}

export function hashtagInput(platform: Platform, hashtags: string[], limit: number) {
  const tags = hashtags.map((h) => h.replace(/^#/, ""));
  return platform === "instagram" ? { hashtags: tags, resultsLimit: limit } : { hashtags: tags, resultsPerPage: limit, shouldDownloadVideos: false };
}

/** From hashtag-search items, collect unique creator handles. */
export function handlesFromHashtagItems(items: Item[]): string[] {
  const set = new Set<string>();
  for (const it of items) {
    const author = it.authorMeta as Item | undefined;
    const h = str(pick(it, "ownerUsername", "username") ?? pick(author, "name", "uniqueId"));
    if (h) set.add(cleanHandle(h));
  }
  return [...set];
}

// ───────────────────────── normalisers ─────────────────────────

function igPost(p: Item): NormalizedPost | null {
  const url = str(pick(p, "url")) ?? (p.shortCode ? `https://www.instagram.com/p/${p.shortCode}/` : null);
  if (!url) return null;
  const type = String(pick(p, "type", "productType") ?? "").toLowerCase();
  return {
    external_id: str(pick(p, "id", "shortCode")),
    url,
    caption: str(pick(p, "caption")),
    posted_at: isoDate(pick(p, "timestamp", "takenAt")),
    views: num(pick(p, "videoPlayCount", "videoViewCount", "playCount")),
    likes: num(pick(p, "likesCount", "likes")),
    comments: num(pick(p, "commentsCount", "comments")),
    is_video: type.includes("video") || type.includes("clips") || p.videoUrl != null,
  };
}

export function normalizeInstagramProfiles(items: Item[]): NormalizedCreator[] {
  return items
    .filter((it) => it.username && !it.error)
    .map((it) => {
      const handle = cleanHandle(String(it.username));
      const bio = str(pick(it, "biography", "bio"));
      const rawPosts = (pick(it, "latestPosts", "posts") as Item[] | undefined) ?? [];
      const posts = rawPosts.map(igPost).filter((p): p is NormalizedPost => !!p);
      const region = inferRegion({
        bio,
        displayName: str(pick(it, "fullName", "full_name")),
        captions: posts.map((p) => p.caption),
        locations: rawPosts.map((p) => str(pick(p, "locationName", "location_name"))),
      });
      return {
        platform: "instagram" as const,
        handle,
        profile_url: profileUrl("instagram", handle),
        display_name: str(pick(it, "fullName", "full_name")),
        bio,
        followers: num(pick(it, "followersCount", "followers")),
        following: num(pick(it, "followsCount", "following")),
        total_posts: num(pick(it, "postsCount", "mediaCount")),
        business_email: str(pick(it, "businessEmail", "publicEmail", "email"))?.toLowerCase() ?? extractEmail(bio),
        external_url: str(pick(it, "externalUrl", "external_url")),
        niche: str(pick(it, "businessCategoryName", "categoryName")),
        posts,
        region,
        raw: { ...it, latestPosts: undefined },
      };
    });
}

/** TikTok profile actors usually return one item per video with authorMeta on each. */
export function normalizeTiktokItems(items: Item[]): NormalizedCreator[] {
  const by = new Map<string, NormalizedCreator>();
  const codes = new Map<string, string[]>(); // handle → per-video country codes
  for (const it of items) {
    const a = (it.authorMeta as Item | undefined) ?? {};
    const h = str(pick(a, "name", "uniqueId")) ?? str(pick(it, "username"));
    if (!h) continue;
    const handle = cleanHandle(h);
    let c = by.get(handle);
    if (!c) {
      const bio = str(pick(a, "signature", "bio"));
      const bioLink = pick(a, "bioLink") as Item | string | undefined;
      c = {
        platform: "tiktok",
        handle,
        profile_url: profileUrl("tiktok", handle),
        display_name: str(pick(a, "nickName", "nickname")),
        bio,
        followers: num(pick(a, "fans", "followers")),
        following: num(pick(a, "following")),
        total_posts: num(pick(a, "video", "videoCount")),
        business_email: extractEmail(bio),
        external_url: typeof bioLink === "string" ? bioLink : str(pick(bioLink, "link")),
        niche: null,
        posts: [],
        raw: a,
      };
      by.set(handle, c);
    }
    const cc = str(pick(it, "locationCreated", "region"));
    if (cc) codes.set(handle, [...(codes.get(handle) ?? []), cc]);
    const url = str(pick(it, "webVideoUrl", "url"));
    if (url)
      c.posts.push({
        external_id: str(pick(it, "id")),
        url,
        caption: str(pick(it, "text", "desc")),
        posted_at: isoDate(pick(it, "createTimeISO", "createTime")),
        views: num(pick(it, "playCount")),
        likes: num(pick(it, "diggCount", "likes")),
        comments: num(pick(it, "commentCount", "comments")),
        is_video: true,
      });
  }
  for (const c of by.values())
    c.region = inferRegion({ bio: c.bio, displayName: c.display_name, captions: c.posts.map((p) => p.caption), countryCodes: codes.get(c.handle) });
  return [...by.values()];
}

export function normalizeApifyItems(platform: Platform, items: Item[]) {
  return platform === "instagram" ? normalizeInstagramProfiles(items) : normalizeTiktokItems(items);
}

// ───────────────────────── Google Maps (compass/crawler-google-places) ─────────────────────────

/** One search ("dentists") in one location ("Austin, TX, USA"). `contacts` adds emails/socials from the business's site. */
export function mapsInput(search: string, location: string, max: number, contacts: boolean, noWebsite = false) {
  return {
    searchStringsArray: [search.trim()],
    locationQuery: location.trim(),
    maxCrawledPlacesPerSearch: max,
    language: "en",
    skipClosedPlaces: true,
    // Leads for Demo Sites: only listings without a website, so there is no site to read contacts from.
    website: noWebsite ? "withoutWebsite" : "allPlaces",
    scrapeContacts: contacts && !noWebsite,
    maxReviews: 0,
    maxImages: 0,
    maxQuestions: 0,
  };
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : str((x as Item)?.value))).filter((x): x is string => !!x) : [];

/** Keeps a listing's own website, not a link to Facebook/Instagram/a booking marketplace page posing as one. */
const NOT_A_SITE = /(facebook\.com|instagram\.com|fb\.me|linktr\.ee|yelp\.com|google\.com|business\.site)/i;

export function normalizeMapsItems(items: Item[]): NormalizedCreator[] {
  const out = new Map<string, NormalizedCreator>();
  for (const it of items) {
    const title = str(pick(it, "title"));
    // CID is numeric, so it survives the lowercase-handle rule; place ids are case-sensitive.
    const cid = str(pick(it, "cid")) ?? str(pick(it, "placeId"))?.toLowerCase();
    if (!title || !cid || out.has(cid)) continue;
    const website = str(pick(it, "website"));
    const ownSite = website && !NOT_A_SITE.test(website) ? website : null;
    const emails = strings(pick(it, "emails"));
    const category = str(pick(it, "categoryName")) ?? strings(pick(it, "categories"))[0] ?? null;
    const country = str(pick(it, "countryCode"))?.toUpperCase() ?? null;
    const address = str(pick(it, "address"));
    const description = str(pick(it, "description"));
    const socials = ["instagrams", "facebooks", "youtubes", "tiktoks", "linkedIns", "twitters"].flatMap((k) => strings(pick(it, k)));
    const bookingLinks = (pick(it, "bookingLinks") as Item[] | undefined) ?? [];
    out.set(cid, {
      platform: "google_maps",
      handle: cid,
      profile_url: str(pick(it, "url")) ?? profileUrl("google_maps", cid),
      display_name: title,
      // The listing's own words, where the opportunity rules look for signals.
      bio: [description, category, address].filter(Boolean).join(" · ") || null,
      followers: null,
      following: null,
      total_posts: null,
      business_email: emails[0]?.toLowerCase() ?? null,
      external_url: ownSite,
      niche: category,
      posts: [],
      business: {
        phone: str(pick(it, "phone", "phoneUnformatted")),
        address,
        rating: num(pick(it, "totalScore")),
        review_count: num(pick(it, "reviewsCount")),
        permanently_closed: pick(it, "permanentlyClosed") === true,
      },
      region: country
        ? { country, confidence: "strong", evidence: `Google Maps listing: ${address ?? country}`, language: null }
        : undefined,
      raw: {
        placeId: pick(it, "placeId"),
        categories: pick(it, "categories"),
        listedWebsite: website,
        socials,
        bookingLinks: bookingLinks.map((b) => str(pick(b, "url"))).filter(Boolean),
        reserveTableUrl: pick(it, "reserveTableUrl"),
        claimThisBusiness: pick(it, "claimThisBusiness"),
        emails,
        price: pick(it, "price"),
        searchString: pick(it, "searchString"),
      },
    });
  }
  return [...out.values()];
}

// ───────────────────────── YouTube (streamers/youtube-scraper + youtube-channel-scraper) ─────────────────────────

/** Step 1: search videos to discover channels. */
export function youtubeSearchInput(queries: string[], perQuery: number) {
  return { searchQueries: queries.map((q) => q.trim()).filter(Boolean), maxResults: perQuery, maxResultsShorts: 0, maxResultStreams: 0 };
}

/** Unique channel URLs from search results, most-seen first. */
export function channelsFromYoutubeSearch(items: Item[]): string[] {
  const seen = new Map<string, number>();
  for (const it of items) {
    const id = str(pick(it, "channelId"));
    const url = id ? `https://www.youtube.com/channel/${id}` : str(pick(it, "channelUrl"));
    if (url) seen.set(url, (seen.get(url) ?? 0) + 1);
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([u]) => u);
}

/** Step 2: channel details + recent videos for each channel. */
export function youtubeChannelInput(channelUrls: string[], videosPerChannel = 10) {
  return { startUrls: channelUrls.map((url) => ({ url })), maxResults: videosPerChannel, maxResultsShorts: 0, maxResultStreams: 0, sortVideosBy: "NEWEST" };
}

/** "23 hours ago" / "3 weeks ago" → ISO date (approximate; YouTube only shows relative dates on channel pages). */
export function relativeDate(v: unknown, now = new Date()): string | null {
  const iso = isoDate(v);
  if (iso) return iso;
  const m = String(v ?? "").match(/(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/i);
  if (!m) return null;
  const ms: Record<string, number> = { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5, month: 2592e6, year: 31536e6 };
  return new Date(now.getTime() - Number(m[1]) * ms[m[2].toLowerCase()]).toISOString();
}

/** Channel scraper returns one item per video, each carrying the channel's details. */
export function normalizeYoutubeItems(items: Item[], now = new Date()): NormalizedCreator[] {
  const by = new Map<string, NormalizedCreator>();
  for (const it of items) {
    const about = (pick(it, "aboutChannelInfo") as Item | undefined) ?? {};
    const channelId = str(pick(it, "channelId")) ?? str(pick(about, "channelId"));
    const username = str(pick(it, "channelUsername")) ?? str(pick(about, "channelUsername"));
    if (!channelId && !username) continue;
    // Handles are lowercase; channel ids are case-sensitive, so prefer the @username and keep the id in the URL.
    const handle = username ? cleanHandle(username) : `channel/${channelId!.toLowerCase()}`;
    let c = by.get(handle);
    if (!c) {
      const description = str(pick(it, "channelDescription")) ?? str(pick(about, "channelDescription"));
      const links = ((pick(it, "channelDescriptionLinks") ?? pick(about, "channelDescriptionLinks")) as Item[] | undefined) ?? [];
      const urls = links.map((l) => str(pick(l, "url"))).filter((u): u is string => !!u);
      const site = urls.find((u) => !/(youtube\.com|youtu\.be|instagram\.com|tiktok\.com|facebook\.com|twitter\.com|x\.com|discord\.)/i.test(u)) ?? null;
      const location = str(pick(it, "channelLocation")) ?? str(pick(about, "channelLocation"));
      c = {
        platform: "youtube",
        handle,
        profile_url: username ? profileUrl("youtube", handle) : `https://www.youtube.com/channel/${channelId}`,
        display_name: str(pick(it, "channelName")) ?? str(pick(about, "channelName")),
        bio: description,
        followers: num(pick(it, "numberOfSubscribers") ?? pick(about, "numberOfSubscribers")),
        following: null,
        total_posts: num(pick(it, "channelTotalVideos") ?? pick(about, "channelTotalVideos")),
        business_email: extractEmail(description),
        external_url: site,
        niche: null,
        posts: [],
        raw: { channelId, location, links: urls, totalViews: pick(it, "channelTotalViews"), joined: pick(it, "channelJoinedDate") },
      };
      c.region = inferRegion({ bio: description, displayName: c.display_name, locations: location ? [location] : [] });
      by.set(handle, c);
    }
    const url = str(pick(it, "url"));
    if (url && str(pick(it, "type")) !== "shorts")
      c.posts.push({
        external_id: str(pick(it, "id")),
        url,
        caption: str(pick(it, "title")),
        posted_at: relativeDate(pick(it, "date"), now),
        views: num(pick(it, "viewCount")),
        likes: num(pick(it, "likes")),
        comments: num(pick(it, "commentsCount")),
        is_video: true,
      });
  }
  return [...by.values()];
}
