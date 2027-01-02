-- Additive owner-only marketing queue. Deploy before the Edge Function.
-- Does not enable a campaign or schedule any job, and never changes legacy posts.
begin;
create table if not exists public.bolt_marketing_campaigns (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id text not null check (product_id in ('zeus_one','bolt','providerguard')),
  brand_id text not null,
  start_date date not null,
  active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(user_id,id,product_id,brand_id)
);
create unique index if not exists bolt_marketing_one_active
  on public.bolt_marketing_campaigns(user_id,product_id) where active;
create table if not exists public.bolt_marketing_slots (
  id uuid primary key,
  campaign_id uuid not null,
  user_id uuid not null,
  product_id text not null,
  brand_id text not null,
  day date not null,
  due_at timestamptz not null,
  content jsonb not null,
  content_hash text not null check (content_hash ~ '^[a-f0-9]{64}$'),
  novelty_hash text not null check (novelty_hash ~ '^[a-f0-9]{64}$'),
  external_id text not null unique,
  state text not null default 'draft' check (state in ('draft','approved','claimed','transmitting','queued','published','unknown','blocked','missed')),
  account_id text,
  pt_brand_id text,
  asset_path text,
  asset_hash text check(asset_hash is null or asset_hash ~ '^[a-f0-9]{64}$'),
  asset_width integer,
  asset_height integer,
  asset_seconds double precision,
  approved_at timestamptz,
  claim_token uuid,
  claimed_at timestamptz,
  transmitted_at timestamptz,
  remote_id text,
  remote_status text,
  note text,
  updated_at timestamptz not null default now(),
  foreign key(user_id,campaign_id,product_id,brand_id)
    references public.bolt_marketing_campaigns(user_id,id,product_id,brand_id) on delete cascade,
  unique(user_id,product_id,day),
  unique(user_id,novelty_hash),
  check (due_at = ((day + case product_id when 'zeus_one' then time '10:00' when 'bolt' then time '12:00' else time '13:00' end) at time zone 'America/Phoenix')),
  check (state in ('draft','missed') or (account_id is not null and pt_brand_id is not null and approved_at is not null and asset_hash is not null and asset_path is not null))
);
-- Never reuse exactly the same visual, even across product campaigns.
create unique index if not exists bolt_marketing_unique_asset
  on public.bolt_marketing_slots(user_id,asset_hash) where asset_hash is not null;
-- A shared Page gets at most one automatic campaign post per Arizona day.
create unique index if not exists bolt_marketing_unique_page_day
  on public.bolt_marketing_slots(user_id,account_id,day) where account_id is not null;
create index if not exists bolt_marketing_due
  on public.bolt_marketing_slots(state,due_at);
alter table public.bolt_marketing_campaigns enable row level security;
alter table public.bolt_marketing_slots enable row level security;
-- No Data API access or direct client writes; Bolt checks the authenticated owner.
revoke all on public.bolt_marketing_campaigns, public.bolt_marketing_slots from anon, authenticated, public;
-- Private creative files: only owner can upload and inspect; no updates/deletes
-- from the client, and hashes are independently rechecked before the handoff.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('bolt-marketing-assets','bolt-marketing-assets',false,26214400,array['image/jpeg','video/mp4'])
on conflict(id) do nothing;
drop policy if exists "bolt marketing owner upload" on storage.objects;
create policy "bolt marketing owner upload" on storage.objects for insert to authenticated
with check (bucket_id='bolt-marketing-assets' and (storage.foldername(name))[1]=auth.uid()::text
  and (storage.foldername(name))[2] is null
  and exists(select 1 from public.bolt_accounts a where a.user_id=auth.uid() and a.is_owner));
drop policy if exists "bolt marketing owner read" on storage.objects;
create policy "bolt marketing owner read" on storage.objects for select to authenticated
using (bucket_id='bolt-marketing-assets' and (storage.foldername(name))[1]=auth.uid()::text
  and exists(select 1 from public.bolt_accounts a where a.user_id=auth.uid() and a.is_owner));
commit;
