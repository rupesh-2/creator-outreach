-- Client-acquisition data model: more platforms, the 14-stage lead pipeline, deal tracking, location confidence,
-- cross-platform prospects, an evidence store and score history. Existing rows are mapped, never deleted.

-- ───────────────────────── platforms & channels ─────────────────────────
-- New enum values are only used by later statements/migrations (Postgres can't use them in the same transaction).
alter type platform add value if not exists 'youtube';
alter type platform add value if not exists 'linkedin';
alter type platform add value if not exists 'x';
alter type platform add value if not exists 'website';
alter type message_channel add value if not exists 'linkedin_message';
alter type message_channel add value if not exists 'x_dm';

-- ───────────────────────── deal tracking & location confidence ─────────────────────────
alter table creators
  add column lost_reason text,
  add column expected_value_usd numeric(10, 2) check (expected_value_usd >= 0),
  add column deal_value_usd numeric(10, 2) check (deal_value_usd >= 0),
  add column closed_at timestamptz,
  -- confirmed = stated by the prospect or verified by you; strong / possible = inferred; unknown = no usable signal.
  add column location_confidence text not null default 'unknown'
    check (location_confidence in ('confirmed', 'strong', 'possible', 'unknown'));

-- Existing detections came from public-signal inference only: label them "possible", never "confirmed".
update creators set location_confidence = 'possible' where country is not null;
update creators set lost_reason = 'Not interested', closed_at = coalesce(closed_at, updated_at) where status = 'not_interested';
update creators set closed_at = coalesce(closed_at, updated_at) where status = 'collaborated';

-- ───────────────────────── 14-stage pipeline ─────────────────────────
alter type creator_status rename to creator_status_v1;
create type creator_status as enum (
  'discovered', 'research_pending', 'qualified', 'opportunity_identified', 'ready_for_review',
  'contacted', 'replied', 'interested', 'discovery_call_scheduled', 'proposal_sent', 'negotiation',
  'won', 'lost', 'do_not_contact'
);

-- Old → new: analyzed → research_pending, pending_review/approved → ready_for_review,
-- meeting_scheduled → discovery_call_scheduled, partnership_discussion → negotiation,
-- collaborated → won, not_interested → lost. Everything else keeps its name.
create function pg_temp.map_status(s text) returns creator_status language sql immutable as $$
  select (case s
    when 'analyzed' then 'research_pending'
    when 'pending_review' then 'ready_for_review'
    when 'approved' then 'ready_for_review'
    when 'meeting_scheduled' then 'discovery_call_scheduled'
    when 'partnership_discussion' then 'negotiation'
    when 'collaborated' then 'won'
    when 'not_interested' then 'lost'
    else s
  end)::creator_status
$$;

alter table creators alter column status drop default;
alter table creators alter column status type creator_status using pg_temp.map_status(status::text);
alter table creators alter column status set default 'discovered';
alter table contact_events alter column from_status type creator_status using pg_temp.map_status(from_status::text);
alter table contact_events alter column to_status type creator_status using pg_temp.map_status(to_status::text);
drop type creator_status_v1;

-- ───────────────────────── prospects (one person or business across platforms) ─────────────────────────
create table prospects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  business_name text,
  website_domain text check (website_domain = lower(website_domain)),
  email text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index prospects_owner_domain on prospects (owner_id, website_domain) where website_domain is not null;
create unique index prospects_owner_email on prospects (owner_id, lower(email)) where email is not null;
create trigger t_prospects before update on prospects for each row execute function touch_updated_at();

alter table creators add column prospect_id uuid references prospects(id) on delete set null;
create index creators_prospect on creators (prospect_id) where prospect_id is not null;

-- ───────────────────────── evidence ─────────────────────────
-- Every fact a score or an opportunity rests on: what was seen, where, when, and how sure we are.
create table evidence (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  creator_id uuid not null references creators(id) on delete cascade,
  category text not null check (category in ('confirmed', 'observed', 'hypothesis')),
  source text not null check (source in ('bio', 'caption', 'website', 'link', 'metrics', 'profile', 'manual', 'import', 'ai')),
  factor text,                       -- scoring factor this supports, if any
  signal text,                       -- short label, e.g. "takes bookings by DM"
  excerpt text not null check (length(trim(excerpt)) > 0),
  url text,
  evidence_date date,
  confidence text not null default 'medium' check (confidence in ('high', 'medium', 'low')),
  created_by text not null default 'user' check (created_by in ('user', 'system', 'ai')),
  created_at timestamptz not null default now()
);
create index evidence_creator on evidence (creator_id, created_at desc);

-- ───────────────────────── score history ─────────────────────────
-- One row whenever a score's total or scoring version changes, so every change is auditable.
create table score_history (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  creator_id uuid not null references creators(id) on delete cascade,
  score text not null check (score in ('quality', 'opportunity')),
  version int not null,
  total int not null check (total between 0 and 100),
  breakdown jsonb not null,
  created_at timestamptz not null default now()
);
create index score_history_creator on score_history (creator_id, score, created_at desc);

-- ───────────────────────── RLS ─────────────────────────
alter table prospects enable row level security;
alter table evidence enable row level security;
alter table score_history enable row level security;
create policy owner_all on prospects for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy owner_all on evidence for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy owner_all on score_history for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
