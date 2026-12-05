-- Once-a-minute scheduler that runs inside Supabase (pg_cron + pg_net), so
-- renders, assembly and posts keep moving on Vercel Hobby without GitHub
-- Actions (whose 5-minute schedule often runs hours apart, or not at all).
--
-- Run this once in the Supabase SQL editor AFTER the app has deployed and
-- connected at least once (that creates the scheduler_token table). First
-- replace YOUR-APP-DOMAIN below with the production domain (for example
-- my-app.vercel.app); if the domain changes later, edit it and run this again.

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'rample-kick';

SELECT cron.schedule(
  'rample-kick',
  '* * * * *',
  $$
  SELECT net.http_get(
    url := 'https://YOUR-APP-DOMAIN/api/cron/kick',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (SELECT token FROM public.scheduler_token WHERE id = 1)),
    timeout_milliseconds := 15000
  );
  $$
);

-- Check it is calling the site (status 202 = working, 401 = token mismatch):
--   SELECT status_code, created FROM net._http_response ORDER BY created DESC LIMIT 5;
-- Stop it:
--   SELECT cron.unschedule('rample-kick');
