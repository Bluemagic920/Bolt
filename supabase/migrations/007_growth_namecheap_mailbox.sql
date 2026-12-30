-- Only the privileged Bolt backend can manage this read-only OAuth connection.
-- The credential itself is encrypted by the installed Supabase Vault extension.
create table if not exists public.bolt_growth_namecheap_mailbox (
  user_id uuid primary key references auth.users(id) on delete cascade,
  generation uuid not null,
  vault_id uuid,
  status text not null default 'ready' check (status in ('ready','connected','unavailable','reauthorize','disconnected')),
  next_poll_at timestamptz not null default now(),
  last_poll_at timestamptz,
  lease_id uuid,
  lease_until timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.bolt_growth_namecheap_mailbox enable row level security;
revoke all on public.bolt_growth_namecheap_mailbox from public, anon, authenticated;
