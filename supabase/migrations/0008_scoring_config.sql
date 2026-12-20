-- 0008: configurable scoring weights and thresholds (Phase 3).
-- Shape: { "quality": { factor: weight }, "opportunity": { factor: weight }, "thresholds": { high, promising, research } }.
-- Empty = the defaults in src/lib/scoring/config.ts; any missing or invalid value falls back to its default.
alter table settings add column scoring_config jsonb not null default '{}'::jsonb
  check (jsonb_typeof(scoring_config) = 'object');

-- Manual evidence is read per lead and factor when rescoring.
create index if not exists evidence_creator_factor on evidence (creator_id, factor);
