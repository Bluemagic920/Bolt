-- Website version of Bolt: accounts, private storage, brand limits, media bucket.
create table if not exists public.bolt_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text,
  is_owner boolean not null default false,
  plan text not null default 'none',
  status text not null default 'none',
  trial_ends timestamptz,
  stripe_customer text,
  stripe_subscription text,
  usage_month text,
  ai_posts int not null default 0,
  ai_images int not null default 0,
  created_at timestamptz not null default now()
);
alter table public.bolt_accounts enable row level security;
create policy "own account read" on public.bolt_accounts for select to authenticated using (user_id = auth.uid());

-- per-user secrets (Buffer key); server only, no client policies
create table if not exists public.bolt_secrets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  buffer_key text,
  updated_at timestamptz not null default now()
);
alter table public.bolt_secrets enable row level security;

create table if not exists public.bolt_docs (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  col text not null check (col in ('brands','posts','images','saved','leads','ideas')),
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, col, id)
);
alter table public.bolt_docs enable row level security;
create policy "own docs select" on public.bolt_docs for select to authenticated using (user_id = auth.uid());
create policy "own docs insert" on public.bolt_docs for insert to authenticated with check (user_id = auth.uid());
create policy "own docs update" on public.bolt_docs for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own docs delete" on public.bolt_docs for delete to authenticated using (user_id = auth.uid());

create or replace function public.bolt_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.bolt_accounts(user_id, email) values (new.id, new.email) on conflict do nothing;
  return new;
end $$;
create trigger bolt_on_auth_user after insert on auth.users for each row execute function public.bolt_new_user();

-- brand limits: starter 1, agency 10, dfy 3, owner unlimited
create or replace function public.bolt_brand_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare acc record; lim int; n int;
begin
  if new.col <> 'brands' then return new; end if;
  if exists (select 1 from public.bolt_docs where user_id = new.user_id and col = 'brands' and id = new.id) then return new; end if;
  select * into acc from public.bolt_accounts where user_id = new.user_id;
  if acc.is_owner then return new; end if;
  lim := case acc.plan when 'agency' then 10 when 'dfy' then 3 when 'starter' then 1 else 0 end;
  select count(*) into n from public.bolt_docs where user_id = new.user_id and col = 'brands';
  if n >= lim then
    if acc.plan = 'starter' then
      raise exception 'BRAND_LIMIT: Starter includes 1 brand. Upgrade to Agency (Billing, top right) for up to 10.';
    else
      raise exception 'BRAND_LIMIT: Your plan includes % brands. Remove one to add another, or contact us for more.', lim;
    end if;
  end if;
  return new;
end $$;
create trigger bolt_brand_limit before insert on public.bolt_docs for each row execute function public.bolt_brand_limit();

-- public media bucket for videos sent to Buffer
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bolt-media', 'bolt-media', true, 52428800, array['video/mp4','video/webm','image/jpeg','image/png'])
on conflict (id) do nothing;
create policy "bolt media upload own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'bolt-media' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "bolt media delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'bolt-media' and (storage.foldername(name))[1] = auth.uid()::text);

-- Brand websites for blog posting (WordPress Application Passwords; server-only access)
create table if not exists public.bolt_sites (
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_id text not null,
  kind text not null default 'wordpress',
  site_url text not null,
  username text not null,
  app_password text not null,
  site_name text,
  updated_at timestamptz not null default now(),
  primary key (user_id, brand_id)
);
alter table public.bolt_sites enable row level security;
revoke all on public.bolt_sites from anon, authenticated;
