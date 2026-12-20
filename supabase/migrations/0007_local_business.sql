-- Phase 1 lead sources: Google Maps businesses (primary) and YouTube channels, both collected through Apify.
-- Additive only: no existing column or row is changed.

-- New enum value is only used by later statements/migrations (Postgres can't use it in the same transaction).
alter type platform add value if not exists 'google_maps';

-- Business listing fields (Google Maps). Null for creators.
alter table creators
  add column phone text,
  add column address text,
  add column rating numeric(2, 1) check (rating between 0 and 5),
  add column review_count int check (review_count >= 0),
  add column permanently_closed boolean not null default false;

-- Actors used for each source. Editable in Settings so a broken or retired actor can be swapped without a deploy.
alter table settings
  add column apify_maps_actor text not null default 'compass/crawler-google-places',
  add column apify_youtube_search_actor text not null default 'streamers/youtube-scraper',
  add column apify_youtube_channel_actor text not null default 'streamers/youtube-channel-scraper',
  -- Hard cap on results per Apify run so one search can't spend the month's credit.
  add column apify_max_results int not null default 100 check (apify_max_results between 1 and 500);
