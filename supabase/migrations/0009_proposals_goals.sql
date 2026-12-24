-- 0009: proposals and monthly goals (Phase 5: CRM and revenue).

-- ───────────────────────── proposals ─────────────────────────
-- One row per proposal you write for a lead. Accepting one marks the lead won with its amount (done in app code).
create table proposals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  creator_id uuid not null references creators(id) on delete cascade,
  title text not null check (length(trim(title)) > 0),
  scope text,
  amount_usd numeric(10, 2) not null check (amount_usd >= 0),
  status text not null default 'draft' check (status in ('draft', 'sent', 'accepted', 'declined', 'withdrawn')),
  sent_at timestamptz,
  decided_at timestamptz,
  decline_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A decision needs a date; only declined proposals carry a reason.
  check ((status in ('accepted', 'declined', 'withdrawn')) = (decided_at is not null)),
  check (decline_reason is null or status = 'declined')
);
create index proposals_creator on proposals (creator_id, created_at desc);
create index proposals_owner_status on proposals (owner_id, status);
create trigger t_proposals before update on proposals for each row execute function touch_updated_at();
alter table proposals enable row level security;
create policy owner_all on proposals for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- ───────────────────────── monthly goals ─────────────────────────
-- Default goal: two paying clients a month, $1,000 revenue (2 × $500, the bottom of the $500–1,000 target).
alter table settings
  add column monthly_client_goal int not null default 2 check (monthly_client_goal between 0 and 100),
  add column monthly_revenue_goal_usd numeric(10, 2) not null default 1000 check (monthly_revenue_goal_usd >= 0);
