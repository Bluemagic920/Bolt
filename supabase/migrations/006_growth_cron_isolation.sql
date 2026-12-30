-- Isolate the Zeus One Growth tick from slow blog/email tasks.
-- No secrets copied: reuse the existing cron command's server-side credential lookup.
-- Apply after deploying index.ts with growthOnly/skipGrowth support.
begin;
do $schedule$
declare
  legacy_id bigint;
  legacy_cmd text;
  legacy_active boolean;
  base_cmd text;
  legacy_body constant text := 'body := ''{}''::jsonb';
  skip_body constant text := 'body := ''{"skipGrowth":true}''::jsonb';
  growth_body constant text := 'body := ''{"growthOnly":true}''::jsonb';
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is unavailable; no scheduling changes made.';
    return;
  end if;
  select jobid,command,active into legacy_id,legacy_cmd,legacy_active
  from cron.job where jobname='bolt-blog-hourly';
  if not found then
    raise notice 'Existing Bolt blog cron not configured; no scheduling changes made.';
    return;
  end if;
  if not legacy_active or position('net.http_post' in legacy_cmd)=0
    or position('/functions/v1/bolt-api' in legacy_cmd)=0
    or position('alerts_key' in legacy_cmd)=0 then
    raise exception 'Bolt blog cron differs from expected authenticated active job; no changes made';
  end if;
  base_cmd := replace(legacy_cmd,skip_body,legacy_body);
  if position(legacy_body in base_cmd)=0 then
    raise exception 'Bolt blog cron body differs from expected format; no changes made';
  end if;
  perform cron.schedule('bolt-growth-hourly','22 * * * *',replace(base_cmd,legacy_body,growth_body));
  perform cron.alter_job(legacy_id,command:=replace(base_cmd,legacy_body,skip_body));
end;
$schedule$;
commit;
-- Rollback, only if necessary: unschedule bolt-growth-hourly, and restore the
-- previous blog cron command by replacing the exact skipGrowth body with {}.
