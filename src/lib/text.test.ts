import { describe, expect, it } from "vitest";
import { buildEvidence } from "@/lib/ai/evidence";
import type { Creator, CreatorPost } from "@/lib/types";
import { sliceSafe, truncate, wellFormed, unescapeNewlines } from "./text";

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("emoji-safe text helpers", () => {
  it("truncate never leaves half an emoji", () => {
    const s = "ab😀cd"; // 😀 is two code units at index 2–3
    expect(truncate(s, 3)).toBe("ab");
    expect(truncate(s, 4)).toBe("ab😀");
    expect(truncate(s, 99)).toBe(s);
  });

  it("sliceSafe moves both ends off a surrogate pair", () => {
    expect(sliceSafe("ab😀cd😀", 3, 7)).toBe("cd");
    expect(LONE.test(sliceSafe("😀😀😀", 1, 5))).toBe(false);
  });

  it("wellFormed replaces lone surrogates so JSON is valid for Postgres", () => {
    expect(wellFormed("ok \uD83D")).toBe("ok \uFFFD");
    expect(wellFormed("ok 😀")).toBe("ok 😀");
  });

  it("regression: a caption cut at 400 inside an emoji no longer produces invalid evidence", () => {
    const caption = "x".repeat(399) + "😀 tail"; // the emoji straddles the 400-character cut
    const creator = { platform: "instagram", handle: "t", profile_url: "u", followers: 1, posts_last_30d: 1 } as unknown as Creator;
    const ev = buildEvidence(creator, [{ caption, url: "p", posted_at: "2026-11-14T00:00:00Z", views: null, likes: 1, comments: 0 } as unknown as CreatorPost]);
    expect(ev.some((e) => LONE.test(e.text))).toBe(false);
  });
});

describe("unescapeNewlines", () => {
  it("turns written-out line breaks into real ones", () => {
    expect(unescapeNewlines("Hi\\n\\nThanks\\r\\nR")).toBe("Hi\n\nThanks\nR");
    expect(unescapeNewlines("Hi\nthere")).toBe("Hi\nthere");
  });
});
