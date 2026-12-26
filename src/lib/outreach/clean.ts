import type { Platform } from "@/lib/types";

/** "(E13)", "[E2, E5]": evidence ids are for our own checks and must never reach a recipient. */
const CITATION = /\s*[([]\s*[EO]\d{1,3}(?:\s*(?:,|;|&|and)\s*[EO]\d{1,3})*\s*[)\]]/g;
const BARE_CITATION = /\b[EO]\d{1,3}\b/;
/** "…who builds simple tools for creators": wrong introduction for a barber or a dentist. */
const CREATOR_CLAUSE = /,?\s+(?:who|that)\s+(?:builds?|makes?|creates?|develops?|works?)\b[^.,;:!?\n–—]*\b(?:for|with)\s+(?:content\s+)?creators\b/gi;
const CREATOR_CLAIM = /\b(?:for|with)\s+(?:content\s+)?creators\b/i;

export const isBusiness = (platform: Platform) => platform === "google_maps";

export function cleanDraft(text: string, platform: Platform): string {
  const t = text.replace(CITATION, "");
  return isBusiness(platform) ? t.replace(CREATOR_CLAUSE, "") : t;
}

/** The Settings bio as this recipient should see it: a local business doesn't hear about work with creators. */
export function senderBioFor(bio: string | null | undefined, platform: Platform): string {
  const b = (bio ?? "").trim();
  if (!isBusiness(platform) || !/\bcreators?\b/i.test(b)) return b;
  const kept = b
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !/\bcreators?\b/i.test(s))
    .join(" ");
  return kept || "Independent software engineer.";
}

/** Mistakes that must be fixed before a message can go out. Null when there are none. */
export function sendProblem(text: string, platform: Platform): string | null {
  const code = text.match(CITATION)?.[0].trim() ?? text.match(BARE_CITATION)?.[0];
  if (code) return `it contains an internal code (“${code}”)`;
  if (/\[your name\]|\[name\]|\{(?:name|business)\}/i.test(text)) return "it still has a placeholder like [your name]";
  if (isBusiness(platform) && CREATOR_CLAIM.test(text)) return "it tells a local business that you work with creators";
  return null;
}
