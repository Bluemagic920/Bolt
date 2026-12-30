-- Autonomous Backlink Acquisition Engine (additive, reversible migration).
-- Preserves all existing 004_growth_engine.sql tables and production records.
-- All new tables are server-only (RLS enabled, no client policies, privileges revoked).

begin;

-- 1. Centralized Product Information Library
create table if not exists public.bolt_growth_products (
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_id text not null,
  product_name text not null,
  website text not null,
  company_name text not null default 'ProfitHarbor AI LLC',
  short_description text not null default '',
  detailed_description text not null default '',
  features jsonb not null default '[]'::jsonb,
  pricing_info text not null default '',
  trial_info text not null default '',
  target_customers text not null default '',
  categories jsonb not null default '[]'::jsonb,
  keywords jsonb not null default '[]'::jsonb,
  logo_url text not null default '',
  screenshot_urls jsonb not null default '[]'::jsonb,
  contact_email text not null default 'support@profitharborai.com',
  contact_name text not null default '',
  competitors jsonb not null default '[]'::jsonb,
  approved_content jsonb not null default '{}'::jsonb,
  approved boolean not null default false,
  approved_at timestamptz,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  primary key (user_id, brand_id)
);

-- 2. Expand opportunity qualification & classification columns on existing table
alter table public.bolt_growth_opportunities
  add column if not exists opportunity_type text not null default 'directory',
  add column if not exists eligibility text not null default 'needs_review'
    check (eligibility in ('eligible','ineligible','needs_review')),
  add column if not exists intake_route text not null default 'unknown'
    check (intake_route in ('api','permitted_form','email_pitch','manual','unknown','paid_rejected','blocked')),
  add column if not exists fee_status text not null default 'unknown'
    check (fee_status in ('free','paid','unknown')),
  add column if not exists fee_evidence text not null default '',
  add column if not exists relevance_score integer not null default 0 check (relevance_score between 0 and 100),
  add column if not exists qualification_reason text not null default '',
  add column if not exists directory_key text not null default '',
  add column if not exists is_duplicate boolean not null default false;

-- Widen kind & status checks safely for expanded discovery types and acquisition states
alter table public.bolt_growth_opportunities drop constraint if exists bolt_growth_opportunities_kind_check;
alter table public.bolt_growth_opportunities
  add constraint bolt_growth_opportunities_kind_check
  check (kind in ('directory','marketplace','launch_platform','industry_directory','comparison','editorial','partnership','competitor','mention'));

alter table public.bolt_growth_opportunities drop constraint if exists bolt_growth_opportunities_status_check;
alter table public.bolt_growth_opportunities
  add constraint bolt_growth_opportunities_status_check
  check (status in ('discovered','reviewed','prepared','submitted','acknowledged','editorial_review','published','contacted','declined','rejected'));

-- 3. Durable Acquisition / Submission Queue
create table if not exists public.bolt_growth_submissions (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_id text not null,
  directory_key text not null,
  directory_name text not null,
  source_url text not null,
  intake_route text not null default 'manual'
    check (intake_route in ('api','permitted_form','email_pitch','manual')),
  adapter_key text not null default 'manual',
  idempotency_key text not null,
  status text not null default 'queued'
    check (status in (
      'queued','prepared','submitted','acknowledged','awaiting_verification',
      'editorial_review','approved','published','rejected','needs_approval',
      'uncertain_delivery','paused','failed','blocked'
    )),
  verification_status text not null default 'none'
    check (verification_status in ('none','pending','verified','failed')),
  payload jsonb not null default '{}'::jsonb,
  receipt_id text not null default '',
  receipt_data jsonb,
  published_url text,
  published_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 10),
  last_error text not null default '',
  next_retry_at timestamptz not null default now(),
  last_attempt_at timestamptz,
  lease_id uuid,
  lease_until timestamptz,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (id),
  unique (user_id, brand_id, directory_key),
  unique (idempotency_key)
);

create index if not exists bolt_growth_submissions_queue_idx
  on public.bolt_growth_submissions(user_id, brand_id, status, next_retry_at);

-- 4. Centralized Approval Center
create table if not exists public.bolt_growth_approvals (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_id text not null,
  submission_id uuid references public.bolt_growth_submissions(id) on delete cascade,
  category text not null check (category in (
    'account_verification','captcha_challenge','missing_product_info',
    'legal_consent','listing_fee','external_publishing','uncertain_submission'
  )),
  title text not null,
  description text not null default '',
  destination text not null default '',
  source_url text not null default '',
  processing_mode text not null default 'manual' check (processing_mode in ('manual','authorized_api')),
  proposed_payload jsonb not null default '{}'::jsonb,
  estimated_cost_mills integer not null default 0 check (estimated_cost_mills >= 0),
  consent_required boolean not null default true,
  status text not null default 'pending' check (status in ('pending','approved','rejected','resolved')),
  resolution_note text not null default '',
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (id)
);

create index if not exists bolt_growth_approvals_pending_idx
  on public.bolt_growth_approvals(user_id, brand_id, status, created_at desc);

-- 5. Business Email Monitoring Events (read-only/inbound categorization, never modifies/deletes mailbox)
create table if not exists public.bolt_growth_email_events (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_id text not null,
  submission_id uuid references public.bolt_growth_submissions(id) on delete set null,
  message_id text not null,
  sender_email text not null,
  recipient_email text not null default 'support@profitharborai.com',
  subject text not null default '',
  category text not null check (category in (
    'acknowledgement','verification_request','approval','rejection','info_request','published','unclassified'
  )),
  extracted_url text,
  snippet text not null default '',
  received_at timestamptz not null default now(),
  trusted boolean not null default false,
  processed boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (id),
  unique (user_id, message_id)
);

create index if not exists bolt_growth_email_events_idx
  on public.bolt_growth_email_events(user_id, brand_id, received_at desc);

-- 6. Extend Backlink Verification columns on existing bolt_growth_links table
alter table public.bolt_growth_links
  add column if not exists publishing_domain text not null default '',
  add column if not exists destination_url text not null default '',
  add column if not exists publication_date timestamptz,
  add column if not exists first_verified_at timestamptz,
  add column if not exists rel_attributes text not null default '',
  add column if not exists http_status integer,
  add column if not exists submission_id uuid references public.bolt_growth_submissions(id) on delete set null;

-- 7. Detailed Activity Logs & Emergency Pause tracking
create table if not exists public.bolt_growth_activity_logs (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_id text not null,
  actor text not null default 'system' check (actor in ('owner','system','scheduler','adapter','email_monitor')),
  event_type text not null,
  summary text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (id)
);

create index if not exists bolt_growth_activity_logs_idx
  on public.bolt_growth_activity_logs(user_id, brand_id, created_at desc);

-- 8. Row Level Security & Privilege Revocation (matches 004_growth_engine.sql)
alter table public.bolt_growth_products enable row level security;
alter table public.bolt_growth_submissions enable row level security;
alter table public.bolt_growth_approvals enable row level security;
alter table public.bolt_growth_email_events enable row level security;
alter table public.bolt_growth_activity_logs enable row level security;

revoke all on
  public.bolt_growth_products,
  public.bolt_growth_submissions,
  public.bolt_growth_approvals,
  public.bolt_growth_email_events,
  public.bolt_growth_activity_logs
from public, anon, authenticated;

commit;
