-- Software Opportunity Score (independent of the creator quality score), website evidence, and a manual
-- adjustment audit trail. Additive only: no existing column or row is changed.

alter table creators
  add column opportunity_score int check (opportunity_score between 0 and 100),
  add column opportunity_priority text check (opportunity_priority in ('high', 'promising', 'research', 'low')),
  add column opportunity_breakdown jsonb,
  add column opportunity_scored_at timestamptz,
  add column prospect_score int check (prospect_score between 0 and 100);
create index creators_owner_opportunity on creators (owner_id, opportunity_score desc nulls last);
create index creators_owner_prospect on creators (owner_id, prospect_score desc nulls last);

-- Public website / link-in-bio pages fetched as evidence (one row per creator + URL, refreshed in place).
create table web_pages (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  creator_id uuid not null references creators(id) on delete cascade,
  url text not null,
  final_url text,
  status text not null check (status in ('ok', 'blocked', 'error')),
  title text,
  text text,
  links jsonb not null default '[]',
  error text,
  fetched_at timestamptz not null default now(),
  unique (creator_id, url)
);
create index web_pages_creator on web_pages (creator_id);

-- Manual score adjustments: never edit a score directly; every change is a row with a reason.
create table score_adjustments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  creator_id uuid not null references creators(id) on delete cascade,
  score text not null default 'opportunity' check (score in ('opportunity')),
  delta int not null check (delta between -100 and 100 and delta <> 0),
  reason text not null check (length(trim(reason)) > 0),
  created_at timestamptz not null default now()
);
create index score_adjustments_creator on score_adjustments (creator_id, created_at desc);

alter table web_pages enable row level security;
alter table score_adjustments enable row level security;
create policy owner_all on web_pages for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy owner_all on score_adjustments for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
