-- Owner-only organic growth pilot. All tables are server-only; no client policies.
-- The budget is measured in thousandths of USD. Reservations count conservatively
-- as spent even on timeouts/errors; no separate settle/release path can overspend.
begin;
create table if not exists public.bolt_growth_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  mode text not null default 'manual' check (mode in ('manual','assisted','autonomous')),
  monthly_mills integer not null default 10000 check (monthly_mills between 0 and 10000),
  updated_at timestamptz not null default now()
);
create table if not exists public.bolt_growth_meter (
  user_id uuid not null references auth.users(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  search_mills integer not null default 0 check (search_mills >= 0),
  draft_mills integer not null default 0 check (draft_mills >= 0),
  visibility_mills integer not null default 0 check (visibility_mills >= 0),
  primary key (user_id, month),
  check (search_mills <= 3000 and draft_mills <= 4000 and visibility_mills <= 3000),
  check (search_mills + draft_mills + visibility_mills <= 10000)
);
create table if not exists public.bolt_growth_sites (
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_id text not null,
  website text not null,
  topic text not null,
  competitor text not null default '',
  scheduled boolean not null default false,
  auto_drafts boolean not null default false check (not auto_drafts or scheduled),
  next_run timestamptz not null default now(),
  last_attempt timestamptz,
  last_scan timestamptz,
  run_id uuid,
  run_until timestamptz,
  last_result jsonb,
  primary key (user_id, brand_id)
);
create index if not exists bolt_growth_due_site_idx on public.bolt_growth_sites(next_run) where scheduled;
create table if not exists public.bolt_growth_runs (
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_id text not null,
  id uuid not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  state text not null default 'running' check (state in ('running','complete','partial','unavailable')),
  result jsonb,
  primary key (user_id,brand_id,id)
);
create index if not exists bolt_growth_runs_recent_idx on public.bolt_growth_runs(user_id,brand_id,started_at desc);
create table if not exists public.bolt_growth_opportunities (
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_id text not null,
  source_url text not null,
  kind text not null check (kind in ('directory','editorial','competitor','mention')),
  title text not null,
  snippet text not null,
  query text not null,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  status text not null default 'discovered' check (status in ('discovered','reviewed','submitted','contacted','declined')),
  draft jsonb,
  primary key (user_id,brand_id,source_url)
);
create index if not exists bolt_growth_opp_recent_idx on public.bolt_growth_opportunities(user_id,brand_id,last_seen desc);
create table if not exists public.bolt_growth_links (
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_id text not null,
  source_url text not null,
  status text not null default 'unverified' check (status in ('unverified','verified','not_found','lost','unknown')),
  ever_verified boolean not null default false,
  evidence jsonb,
  checked_at timestamptz,
  next_check timestamptz not null default now(),
  check_id uuid,
  check_until timestamptz,
  primary key (user_id,brand_id,source_url)
);
create index if not exists bolt_growth_due_link_idx on public.bolt_growth_links(next_check);
create table if not exists public.bolt_growth_drafts (
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_id text not null,
  id uuid not null,
  kind text not null check (kind in ('outreach','article')),
  source_url text,
  data jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id,brand_id,id)
);
alter table public.bolt_growth_settings enable row level security;
alter table public.bolt_growth_meter enable row level security;
alter table public.bolt_growth_sites enable row level security;
alter table public.bolt_growth_runs enable row level security;
alter table public.bolt_growth_opportunities enable row level security;
alter table public.bolt_growth_links enable row level security;
alter table public.bolt_growth_drafts enable row level security;
revoke all on public.bolt_growth_settings, public.bolt_growth_meter, public.bolt_growth_sites,
  public.bolt_growth_runs, public.bolt_growth_opportunities, public.bolt_growth_links,
  public.bolt_growth_drafts from public, anon, authenticated;
commit;
