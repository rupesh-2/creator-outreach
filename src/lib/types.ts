export const PLATFORMS = ["google_maps", "youtube", "linkedin", "instagram", "tiktok", "x", "website"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PLATFORM_LABELS: Record<Platform, string> = {
  google_maps: "Google Maps",
  linkedin: "LinkedIn",
  youtube: "YouTube",
  instagram: "Instagram",
  tiktok: "TikTok",
  x: "X",
  website: "Website",
};

/** The 14-stage lead pipeline, in order. */
export const CREATOR_STATUSES = [
  "discovered",
  "research_pending",
  "qualified",
  "opportunity_identified",
  "ready_for_review",
  "contacted",
  "replied",
  "interested",
  "discovery_call_scheduled",
  "proposal_sent",
  "negotiation",
  "won",
  "lost",
  "do_not_contact",
] as const;
export type CreatorStatus = (typeof CREATOR_STATUSES)[number];

export const STATUS_LABELS: Record<CreatorStatus, string> = {
  discovered: "Discovered",
  research_pending: "Research pending",
  qualified: "Qualified",
  opportunity_identified: "Opportunity identified",
  ready_for_review: "Ready for review",
  contacted: "Contacted",
  replied: "Replied",
  interested: "Interested",
  discovery_call_scheduled: "Discovery call scheduled",
  proposal_sent: "Proposal sent",
  negotiation: "Negotiation",
  won: "Won",
  lost: "Lost",
  do_not_contact: "Do not contact",
};

/** Before first contact: automation may move a lead forward through these, never backward or past them. */
export const PRE_CONTACT_STATUSES: CreatorStatus[] = ["discovered", "research_pending", "qualified", "opportunity_identified", "ready_for_review"];
/** In conversation: follow-ups apply, counted as active relationships. */
export const ACTIVE_STATUSES: CreatorStatus[] = ["contacted", "replied", "interested", "discovery_call_scheduled", "proposal_sent", "negotiation"];
/** Closed or blocked: no outreach. */
export const CLOSED_STATUSES: CreatorStatus[] = ["won", "lost", "do_not_contact"];

/** contact_events.body prefix for a sample website shown to a lead (type "sent"). */
export const DEMO_EVENT = "Demo site via";

export type LocationConfidence = "confirmed" | "strong" | "possible" | "unknown";
export const LOCATION_CONFIDENCE_LABELS: Record<LocationConfidence, string> = {
  confirmed: "Confirmed",
  strong: "Strong evidence",
  possible: "Possible",
  unknown: "Unknown",
};

export type Priority = "high" | "medium" | "low";
export type DataSource = "csv" | "manual" | "apify" | "api" | "creator_submitted";
export type MessageChannel = "instagram_dm" | "tiktok_dm" | "email" | "linkedin_message" | "x_dm";
export type MessageKind = "initial" | "follow_up" | "reply";
export type MessageState = "draft" | "approved" | "sent" | "received" | "discarded";

export interface ScoreComponent {
  key: string;
  label: string;
  points: number;
  max: number;
  reason: string;
  /** measured = computed from collected data; estimated = proxy/heuristic; insufficient_data = not enough evidence */
  confidence: "measured" | "estimated" | "insufficient_data";
  /** false = doesn't apply to this kind of lead (e.g. posting consistency for a Google Maps listing); left out of the total. */
  applicable?: boolean;
  /** Evidence you recorded that contributed to this factor. */
  evidence?: { category: "confirmed" | "observed"; excerpt: string; url?: string | null }[];
}

export interface ScoreBreakdown {
  version?: number;
  total: number;
  priority: Priority;
  components: ScoreComponent[];
  warnings: string[];
}

export interface Creator {
  id: string;
  owner_id: string;
  platform: Platform;
  handle: string;
  profile_url: string;
  country: string | null;
  country_evidence: string | null;
  location_confidence: LocationConfidence;
  prospect_id: string | null;
  lost_reason: string | null;
  expected_value_usd: number | null;
  deal_value_usd: number | null;
  closed_at: string | null;
  language: "en" | "other" | null;
  display_name: string | null;
  bio: string | null;
  followers: number | null;
  following: number | null;
  total_posts: number | null;
  business_email: string | null;
  external_url: string | null;
  niche: string | null;
  /** Google Maps listing fields; null for creators. */
  phone: string | null;
  address: string | null;
  rating: number | null;
  review_count: number | null;
  permanently_closed: boolean;
  avg_views: number | null;
  median_views: number | null;
  engagement_rate: number | null;
  posts_last_30d: number | null;
  last_posted_at: string | null;
  score: number | null;
  priority: Priority | null;
  score_breakdown: ScoreBreakdown | null;
  opportunity_score: number | null;
  opportunity_priority: "high" | "promising" | "research" | "low" | null;
  opportunity_breakdown: import("@/lib/scoring/opportunity").OpportunityBreakdown | null;
  prospect_score: number | null;
  scored_at: string | null;
  status: CreatorStatus;
  last_contacted_at: string | null;
  follow_up_at: string | null;
  notes: string | null;
  collaboration_opportunities: string | null;
  data_source: DataSource;
  source_ref: string | null;
  collected_at: string;
  data_permission: string;
  created_at: string;
  updated_at: string;
}

export interface CreatorPost {
  id: string;
  creator_id: string;
  external_id: string | null;
  url: string;
  caption: string | null;
  posted_at: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  is_video: boolean;
  data_source: DataSource;
  collected_at: string;
}

export interface Message {
  id: string;
  creator_id: string;
  analysis_id: string | null;
  batch_id: string | null;
  channel: MessageChannel;
  kind: MessageKind;
  state: MessageState;
  subject: string | null;
  generated_body: string | null;
  body: string;
  sent_body: string | null;
  recommended: boolean;
  rationale: string | null;
  approved_at: string | null;
  sent_at: string | null;
  created_at: string;
}

export interface Settings {
  owner_id: string;
  sender_name: string;
  sender_bio: string;
  sender_email: string | null;
  target_niches: string[];
  min_followers: number;
  max_followers: number;
  daily_email_limit: number;
  llm_provider: string;
  analysis_model: string;
  outreach_model: string;
  apify_instagram_actor: string;
  apify_tiktok_actor: string;
  apify_maps_actor: string;
  apify_youtube_search_actor: string;
  apify_youtube_channel_actor: string;
  apify_max_results: number;
  auto_draft: boolean;
  auto_draft_min_score: number;
  auto_draft_proposition: "mvp" | "partnership" | "open";
  auto_draft_include_budget: boolean;
  email_signature: string;
  target_countries: string[];
  /** Scoring weights and thresholds (migration 0008); missing/partial values fall back to defaults. */
  scoring_config?: unknown;
  /** Migration 0009; absent before it's applied. */
  monthly_client_goal?: number;
  monthly_revenue_goal_usd?: number | string;
}

export type ProposalStatus = "draft" | "sent" | "accepted" | "declined" | "withdrawn";
export const PROPOSAL_STATUS_LABELS: Record<ProposalStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  accepted: "Accepted",
  declined: "Declined",
  withdrawn: "Withdrawn",
};

export interface Proposal {
  id: string;
  creator_id: string;
  title: string;
  scope: string | null;
  amount_usd: number | string; // numeric comes back as a string from PostgREST
  status: ProposalStatus;
  sent_at: string | null;
  decided_at: string | null;
  decline_reason: string | null;
  created_at: string;
}

export type EvidenceCategory = "confirmed" | "observed" | "hypothesis";
export type EvidenceRecordSource = "bio" | "caption" | "website" | "link" | "metrics" | "profile" | "manual" | "import" | "ai";

export interface EvidenceRecord {
  id: string;
  creator_id: string;
  category: EvidenceCategory;
  source: EvidenceRecordSource;
  factor: string | null;
  signal: string | null;
  excerpt: string;
  url: string | null;
  evidence_date: string | null;
  confidence: "high" | "medium" | "low";
  created_by: "user" | "system" | "ai";
  created_at: string;
}

export interface Prospect {
  id: string;
  name: string;
  business_name: string | null;
  website_domain: string | null;
  email: string | null;
  notes: string | null;
  created_at: string;
}
