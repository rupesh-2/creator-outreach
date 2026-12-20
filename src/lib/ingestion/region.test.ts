import { describe, expect, it } from "vitest";
import { countryOf, detectLanguage, inferRegion, inTargetRegion } from "./region";

describe("countryOf", () => {
  it.each([
    ["Manhattan, New York", "US"],
    ["Jupiter, Florida", "US"],
    ["Austin, TX", "US"],
    ["Melbourne, Victoria, Australia", "AU"],
    ["Melbourne, Florida", "US"],
    ["Victoria, British Columbia", "CA"],
    ["Calgary Alberta, Canada", "CA"],
    ["Bondi Beach, Sydney", "AU"],
    ["Bandung", "ID"],
    ["Istanbul, Turkey", "TR"],
    ["Parda Bcn", "ES"],
    ["Music Rhythm K", null],
    ["Travelling South America", null],
    ["Latin America food tour", null],
    ["Tbilisi, Georgia", null],
    ["Made in America", "US"],
    ["おすすめ", null],
  ])("%s → %s", (text, cc) => expect(countryOf(text)).toBe(cc));
});

describe("inferRegion", () => {
  it("uses repeated post location tags", () => {
    const r = inferRegion({ locations: Array(9).fill("Manhattan, New York") });
    expect(r.country).toBe("US");
    expect(r.evidence).toContain("Manhattan, New York");
  });
  it("uses flags and places in the bio", () => {
    expect(inferRegion({ bio: "Sydney based PT 🇦🇺 | meal prep" }).country).toBe("AU");
  });
  it("uses TikTok per-video country codes", () => {
    expect(inferRegion({ countryCodes: ["AU", "AU", "AU"] }).country).toBe("AU");
  });
  it("labels confidence: strong for agreeing signals, possible for one weak signal", () => {
    expect(inferRegion({ bio: "Sydney based PT 🇦🇺" }).confidence).toBe("strong");
    expect(inferRegion({ bio: "coach in Sydney" }).confidence).toBe("possible");
    expect(inferRegion({ countryCodes: ["AU", "AU", "AU"] }).confidence).toBe("strong");
    expect(inferRegion({ bio: "fitness coach" }).confidence).toBe("unknown");
  });
  it("returns unknown when signals conflict or are weak", () => {
    expect(inferRegion({ locations: ["Tampa, Florida", "Toronto"] }).country).toBeNull();
    expect(inferRegion({ bio: "fitness coach" }).country).toBeNull();
  });
});

describe("detectLanguage", () => {
  it("detects English captions", () => {
    expect(detectLanguage(["Here is my high protein meal prep for the week, all you need is chicken and rice. Save this for later and tag a friend who loves to cook."])).toBe("en");
  });
  it("detects non-English captions", () => {
    expect(detectLanguage(["Gerak sambil rebahan untuk pemula, terima kasih atas kunjungan anda, spill produk di keranjang kuning ya kak semoga bermanfaat"])).toBe("other");
    expect(detectLanguage(["Nutriólogo y entrenador, programas personalizados de nutrición y entrenamiento para alcanzar tus metas con disciplina"])).toBe("other");
  });
  it("returns null when there's too little text", () => expect(detectLanguage(["gym 💪"])).toBeNull());
});

describe("inTargetRegion", () => {
  const targets = ["US", "AU"];
  it("allows only known target countries; language is not location", () => {
    expect(inTargetRegion({ country: "AU" }, targets)).toBe(true);
    expect(inTargetRegion({ country: "CA" }, targets)).toBe(false);
    expect(inTargetRegion({ country: null }, targets)).toBe(false);
  });
  it("allows everyone when no targets are set", () => expect(inTargetRegion({ country: "ID" }, [])).toBe(true));
});
