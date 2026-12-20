import { describe, expect, it } from "vitest";
import { handlesFromHashtagItems, normalizeInstagramProfiles, normalizeTiktokItems } from "./apify";
import { parseCreatorsCsv } from "./csv";
import { cleanHandle, num, parsePlatform, parseProfileUrl, profileUrl, rate } from "./normalize";

describe("normalize helpers", () => {
  it("parses compact numbers and rates", () => {
    expect(num("12.5k")).toBe(12500);
    expect(num("1,200")).toBe(1200);
    expect(num("1.2M")).toBe(1_200_000);
    expect(num("n/a")).toBeNull();
    expect(rate("4.5%")).toBeCloseTo(0.045);
    expect(rate("0.045")).toBeCloseTo(0.045);
    expect(rate("4.5")).toBeCloseTo(0.045);
  });
  it("cleans handles and URLs", () => {
    expect(cleanHandle("@Foo.Bar")).toBe("foo.bar");
    expect(cleanHandle("https://www.tiktok.com/@cook_it?lang=en")).toBe("cook_it");
    expect(cleanHandle("https://instagram.com/someone/")).toBe("someone");
  });
});

describe("csv", () => {
  it("merges creator rows and collects posts", () => {
    const csv = `platform,handle,followers,bio,post_url,post_views,post_likes,post_comments,post_posted_at
instagram,@mia,24k,"Email me: Mia@Example.com",https://ig/p/1,10k,800,40,2026-11-01
instagram,mia,,,https://ig/p/2,12000,900,50,2026-11-05
tiktok,,5000,,,,,,
`;
    const { creators, errors } = parseCreatorsCsv(csv);
    expect(creators).toHaveLength(1);
    expect(creators[0].followers).toBe(24000);
    expect(creators[0].business_email).toBe("mia@example.com");
    expect(creators[0].posts).toHaveLength(2);
    expect(errors.some((e) => e.includes("Row 4"))).toBe(true);
  });
});

describe("apify normalisers", () => {
  it("instagram profile", () => {
    const [c] = normalizeInstagramProfiles([
      {
        username: "Mia",
        fullName: "Mia",
        biography: "meal prep",
        followersCount: 24000,
        followsCount: 300,
        latestPosts: [{ shortCode: "abc", caption: "lunch", timestamp: "2026-11-01T00:00:00Z", videoPlayCount: 9000, likesCount: 500, commentsCount: 20, type: "Video" }],
      },
    ]);
    expect(c.handle).toBe("mia");
    expect(c.posts[0].url).toBe("https://www.instagram.com/p/abc/");
    expect(c.posts[0].views).toBe(9000);
  });

  it("tiktok groups videos by author", () => {
    const cs = normalizeTiktokItems([
      { authorMeta: { name: "chef", fans: 50000, signature: "biz: chef@x.co" }, webVideoUrl: "https://t/1", playCount: 100, createTime: 1762000000 },
      { authorMeta: { name: "chef", fans: 50000 }, webVideoUrl: "https://t/2", playCount: 200, createTime: 1762100000 },
    ]);
    expect(cs).toHaveLength(1);
    expect(cs[0].posts).toHaveLength(2);
    expect(cs[0].business_email).toBe("chef@x.co");
  });

  it("extracts handles from hashtag results", () => {
    expect(handlesFromHashtagItems([{ ownerUsername: "A" }, { authorMeta: { name: "b" } }, { ownerUsername: "a" }]).sort()).toEqual(["a", "b"]);
  });
});

describe("profile URLs across platforms", () => {
  it("parses profile URLs into platform + handle + canonical URL", () => {
    expect(parseProfileUrl("https://www.linkedin.com/in/Jane-Doe-123/?trk=x")).toEqual({ platform: "linkedin", handle: "in/jane-doe-123", profile_url: "https://www.linkedin.com/in/jane-doe-123/" });
    expect(parseProfileUrl("uk.linkedin.com/company/Acme-Studio")).toMatchObject({ platform: "linkedin", handle: "company/acme-studio" });
    expect(parseProfileUrl("https://youtube.com/@FitWithJane/videos")).toEqual({ platform: "youtube", handle: "fitwithjane", profile_url: "https://www.youtube.com/@fitwithjane" });
    expect(parseProfileUrl("https://www.youtube.com/channel/UCabcDEF123")).toEqual({ platform: "youtube", handle: "channel/ucabcdef123", profile_url: "https://www.youtube.com/channel/UCabcDEF123" });
    expect(parseProfileUrl("https://twitter.com/JaneBuilds")).toMatchObject({ platform: "x", handle: "janebuilds", profile_url: "https://x.com/janebuilds" });
    expect(parseProfileUrl("https://www.tiktok.com/@cook_it?lang=en")).toMatchObject({ platform: "tiktok", handle: "cook_it" });
    expect(parseProfileUrl("instagram.com/inkstudio.syd/")).toMatchObject({ platform: "instagram", handle: "inkstudio.syd" });
    expect(parseProfileUrl("https://www.JaneFit.com.au/book?x=1")).toEqual({ platform: "website", handle: "janefit.com.au", profile_url: "https://janefit.com.au/" });
  });
  it("rejects posts, non-profile pages and non-URLs", () => {
    expect(parseProfileUrl("https://www.instagram.com/p/Cabc123/")).toBeNull();
    expect(parseProfileUrl("https://x.com/i/status/1")).toBeNull();
    expect(parseProfileUrl("https://www.linkedin.com/feed/")).toBeNull();
    expect(parseProfileUrl("https://www.youtube.com/watch?v=abc")).toBeNull();
    expect(parseProfileUrl("just some words")).toBeNull();
    expect(parseProfileUrl("localhost")).toBeNull();
  });
  it("cleans handles for every platform without breaking dotted Instagram names", () => {
    expect(cleanHandle("jane.fit")).toBe("jane.fit");
    expect(cleanHandle("https://www.linkedin.com/in/jane-doe/")).toBe("in/jane-doe");
    expect(cleanHandle("in/Jane-Doe")).toBe("in/jane-doe");
    expect(cleanHandle("youtube.com/@FitWithJane")).toBe("fitwithjane");
  });
  it("round-trips profile URLs and parses platform names", () => {
    expect(profileUrl("linkedin", "jane-doe")).toBe("https://www.linkedin.com/in/jane-doe/");
    expect(profileUrl("website", "janefit.com")).toBe("https://janefit.com/");
    expect(["LinkedIn", "yt", "Twitter", "X", "Website", "ig"].map(parsePlatform)).toEqual(["linkedin", "youtube", "x", "x", "website", "instagram"]);
  });
});
