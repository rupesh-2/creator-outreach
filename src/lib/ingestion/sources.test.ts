import { describe, expect, it } from "vitest";
import { channelsFromYoutubeSearch, mapsInput, normalizeMapsItems, normalizeYoutubeItems, relativeDate, youtubeChannelInput } from "./apify";

// Shapes taken from the actors' documented output (compass/crawler-google-places, streamers/youtube-channel-scraper).
const place = {
  title: "Bright Smile Dental",
  categoryName: "Dentist",
  categories: ["Dentist", "Cosmetic dentist"],
  address: "175 Main St, Austin, TX 78701",
  countryCode: "US",
  website: "http://brightsmileaustin.com/",
  phone: "(512) 555-0100",
  totalScore: 4.7,
  reviewsCount: 212,
  permanentlyClosed: false,
  placeId: "ChIJJQz5EZzKw4kRCZ95UajbyGw",
  cid: "7838756667406262025",
  url: "https://www.google.com/maps/place/?q=place_id:ChIJJQz5EZzKw4kRCZ95UajbyGw",
  emails: ["Hello@BrightSmileAustin.com"],
  bookingLinks: [],
};

describe("Google Maps", () => {
  it("builds a capped, single-location input", () => {
    expect(mapsInput(" dentist ", "Austin, TX, USA", 40, true)).toMatchObject({
      searchStringsArray: ["dentist"],
      locationQuery: "Austin, TX, USA",
      maxCrawledPlacesPerSearch: 40,
      scrapeContacts: true,
      skipClosedPlaces: true,
      maxReviews: 0,
      website: "allPlaces",
    });
    expect(mapsInput("barber", "Sydney", 40, true, true)).toMatchObject({ website: "withoutWebsite", scrapeContacts: false });
  });

  it("normalises a listing into a business lead", () => {
    const [b] = normalizeMapsItems([place]);
    expect(b).toMatchObject({
      platform: "google_maps",
      handle: "7838756667406262025",
      display_name: "Bright Smile Dental",
      niche: "Dentist",
      business_email: "hello@brightsmileaustin.com",
      external_url: "http://brightsmileaustin.com/",
      business: { phone: "(512) 555-0100", rating: 4.7, review_count: 212, permanently_closed: false },
      region: { country: "US", confidence: "strong" },
    });
  });

  it("dedupes by CID, skips items without a name, and treats a Facebook page as no website", () => {
    const fb = { ...place, cid: "1", website: "https://www.facebook.com/brightsmile", emails: [{ value: "x@y.com" }] };
    const out = normalizeMapsItems([place, place, fb, { cid: "2" }]);
    expect(out).toHaveLength(2);
    expect(out[1].external_url).toBeNull();
    expect(out[1].business_email).toBe("x@y.com");
  });
});

describe("YouTube", () => {
  it("collects unique channels from search results, most frequent first", () => {
    const items = [{ channelId: "UCa" }, { channelId: "UCb" }, { channelId: "UCb" }, { channelUrl: "https://www.youtube.com/@c" }];
    expect(channelsFromYoutubeSearch(items)).toEqual([
      "https://www.youtube.com/channel/UCb",
      "https://www.youtube.com/channel/UCa",
      "https://www.youtube.com/@c",
    ]);
    expect(youtubeChannelInput(["https://www.youtube.com/@c"]).startUrls).toEqual([{ url: "https://www.youtube.com/@c" }]);
  });

  it("turns relative dates into ISO dates", () => {
    const now = new Date("2026-12-20T00:00:00Z");
    expect(relativeDate("2 days ago", now)).toBe("2026-12-18T00:00:00.000Z");
    expect(relativeDate("2026-01-05", now)).toBe("2026-01-05T00:00:00.000Z");
    expect(relativeDate("Streamed", now)).toBeNull();
  });

  it("groups videos by channel and keeps channel details", () => {
    const channel = {
      channelId: "UCTgwcoeGGKmZ3zzCXN2qo_A",
      channelUsername: "CoachJess",
      channelName: "Coach Jess",
      numberOfSubscribers: 48_000,
      channelTotalVideos: 210,
      channelDescription: "Online coaching for busy moms. Business: jess@coachjess.com",
      channelDescriptionLinks: [{ url: "https://www.instagram.com/coachjess" }, { url: "https://coachjess.com/programs" }],
      channelLocation: "United States",
    };
    const now = new Date("2026-12-20T00:00:00Z");
    const out = normalizeYoutubeItems(
      [
        { ...channel, id: "v1", url: "https://www.youtube.com/watch?v=v1", title: "My 12-week program", date: "3 days ago", viewCount: 9000, type: "video" },
        { ...channel, id: "v2", url: "https://www.youtube.com/watch?v=v2", title: "Short", date: "1 day ago", viewCount: 100, type: "shorts" },
      ],
      now,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      platform: "youtube",
      handle: "coachjess",
      followers: 48_000,
      business_email: "jess@coachjess.com",
      external_url: "https://coachjess.com/programs",
      region: { country: "US" },
    });
    expect(out[0].posts.map((p) => p.external_id)).toEqual(["v1"]);
  });
});
