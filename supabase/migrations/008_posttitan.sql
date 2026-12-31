-- The owner's PostTitan API key. Same table and protection as the Buffer key: only the server can read it.
alter table public.bolt_secrets add column if not exists posttitan_key text;
