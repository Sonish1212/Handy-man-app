-- Security fix from the 6 December 2026 audit (finding HMA-05, medium).
--
-- A team member could save a note "written by" someone else, hand a job or
-- client to another creator, or backdate a job so its money falls in another
-- month. Cause: created_by and created_at had sensible defaults, but nothing
-- stopped the page (or anyone calling the API) from sending other values.
-- Fix: the database stamps who and when itself, and never lets them change.
--
-- Work done straight in the Supabase dashboard (no signed-in user) can still
-- set these on new rows, for example to import old records by hand.

create or replace function public.ops_stamp_author()
returns trigger language plpgsql set search_path = '' as $$
declare
  me uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' then
    if me is not null then
      new.created_by := me;
      new.created_at := now();
    end if;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;
revoke execute on function public.ops_stamp_author() from public, anon, authenticated;

create trigger ops_clients_stamp before insert or update on public.ops_clients
  for each row execute function public.ops_stamp_author();
create trigger ops_jobs_stamp before insert or update on public.ops_jobs
  for each row execute function public.ops_stamp_author();
create trigger ops_job_events_stamp before insert or update on public.ops_job_events
  for each row execute function public.ops_stamp_author();
