-- Bolt by Zeus One: website reader, image reader and post-image hosting.
-- Functions live in a private "reader" schema; they are called only through the
-- Supabase connector (execute_sql), never through the public API.

create extension if not exists http with schema extensions;
create schema if not exists reader;
revoke all on schema reader from public, anon, authenticated;

-- Fetch a public web page as text (HTML, robots.txt, JSON feeds).
create or replace function reader.fetch_page(target text)
returns jsonb
language plpgsql
set search_path = extensions, public
as $$
declare
  host text;
  resp extensions.http_response;
  body text;
  ctype text;
begin
  if target !~* '^https?://[^/\s]+' then
    return jsonb_build_object('ok', false, 'error', 'URL must start with http:// or https://');
  end if;
  host := lower(substring(target from '^https?://(?:[^@/]*@)?([^/:?#]+)'));
  if host is null
     or host ~ '^[0-9.]+$' or host like '%:%' or host like '[%'
     or host in ('localhost','metadata.google.internal')
     or host like '%.local' or host like '%.internal' or host like '%.localhost'
     or host like '%supabase.co' or host like '%supabase.com' or position('.' in host) = 0 then
    return jsonb_build_object('ok', false, 'error', 'That address is not allowed');
  end if;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '15');
  perform extensions.http_set_curlopt('CURLOPT_USERAGENT', 'Mozilla/5.0 (compatible; SEOStudioBot/1.0)');
  resp := extensions.http(('GET', target, null, null, null)::extensions.http_request);
  select value into ctype from unnest(resp.headers) where lower(field) = 'content-type' limit 1;
  body := left(coalesce(resp.content, ''), 600000);
  return jsonb_build_object('ok', resp.status < 400, 'status', resp.status, 'content_type', ctype,
                            'bytes', length(coalesce(resp.content,'')), 'html', body);
exception when others then
  return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;
revoke all on function reader.fetch_page(text) from public, anon, authenticated;

-- Fetch an image as base64 through the img64 edge function (binary can't pass through http as text).
-- Replace <PROJECT_REF> and <IMG64_KEY> when deploying.
create or replace function reader.fetch_image(target text)
returns jsonb
language plpgsql
set search_path = extensions, public
as $$
declare
  resp extensions.http_response;
begin
  if target !~* '^https?://[^/\s]+' then
    return jsonb_build_object('ok', false, 'error', 'bad url');
  end if;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '25');
  resp := extensions.http_get('https://<PROJECT_REF>.supabase.co/functions/v1/img64?k=<IMG64_KEY>&url=' || extensions.urlencode(target));
  return resp.content::jsonb;
exception when others then
  return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;
revoke all on function reader.fetch_image(text) from public, anon, authenticated;

-- Post images handed to Buffer, served publicly by the media edge function.
create table if not exists public.media (
  id text primary key check (id ~ '^[a-z0-9]{16,40}$'),
  mime text not null default 'image/jpeg',
  b64 text not null,
  created_at timestamptz not null default now()
);
alter table public.media enable row level security;
revoke all on public.media from anon, authenticated;

create or replace function reader.save_media(mid text, b64data text)
returns jsonb
language plpgsql
as $$
begin
  if mid !~ '^[a-z0-9]{16,40}$' then return jsonb_build_object('ok',false,'error','bad id'); end if;
  if length(b64data) > 1800000 then return jsonb_build_object('ok',false,'error','image too large'); end if;
  insert into public.media(id, b64) values (mid, b64data)
    on conflict (id) do update set b64 = excluded.b64, created_at = now();
  delete from public.media where created_at < now() - interval '120 days';
  return jsonb_build_object('ok', true, 'url', 'https://<PROJECT_REF>.supabase.co/functions/v1/media/' || mid || '.jpg');
end;
$$;
revoke all on function reader.save_media(text, text) from public, anon, authenticated;

-- Chunked transfer: large answers are stored here and read back in pieces.
create table if not exists reader.blobs (
  id text primary key check (id ~ '^[a-z0-9]{12,40}$'),
  data text not null,
  created_at timestamptz not null default now()
);
revoke all on reader.blobs from public, anon, authenticated;
-- See reader.fetch_page_to, reader.fetch_image_to and reader.chunk in the live project.
