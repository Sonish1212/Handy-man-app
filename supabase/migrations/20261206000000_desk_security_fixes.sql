-- Security fixes from the 6 December 2026 audit (findings HMA-01, HMA-02, HMA-03).
--
-- HMA-02  A team account could delete a job, and its history went with it.
--         Cause: one "for all" rule (which includes delete) and history set to
--         "on delete cascade". Fix: the team can no longer delete Desk records
--         (a job is cancelled with a reason instead) and history blocks deletes.
-- HMA-01  Price, worker share, quote, payment method, collector and rating
--         could be changed without a trace. Cause: the history trigger only
--         watched worker, status and money received. Fix: every one of those
--         changes is written to the history, old value -> new value.
-- HMA-03  Every team account had the founders' full power, including making
--         anyone an admin, unlogged. Cause: only one team role existed. Fix: a
--         "staff" role that can use the Desk and nothing else, and a permanent
--         log of every role change. Only admins (the founders) change roles.

-- ---------------------------------------------------------------------------
-- HMA-03 part 1: the staff role
-- ---------------------------------------------------------------------------
-- The new value is compared as text below, so this script can add it and use
-- it in one run.
alter type public.user_role add value if not exists 'staff';

create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and role::text = 'staff'
  );
$$;

-- Admins and staff: everyone who may use the Desk.
create or replace function public.is_desk_team()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and role::text in ('admin', 'staff')
  );
$$;

revoke execute on function public.is_staff() from public, anon;
revoke execute on function public.is_desk_team() from public, anon;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_desk_team() to authenticated;

-- What the Desk needs to know about the person signed in.
create or replace function public.desk_role()
returns text language sql stable security definer set search_path = '' as $$
  select role::text from public.profiles
  where id = (select auth.uid()) and role::text in ('admin', 'staff');
$$;
revoke execute on function public.desk_role() from public, anon;
grant execute on function public.desk_role() to authenticated;

-- Names for the history ("by Sonish"). Staff can't read profiles directly, so
-- they never see customers' details; this returns the team only.
create or replace function public.desk_team()
returns table (id uuid, full_name text, email text, role text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_desk_team() then
    raise exception 'Only team accounts can do this.' using errcode = '42501';
  end if;
  return query
    select p.id, p.full_name, p.email, p.role::text from public.profiles p
    where p.role::text in ('admin', 'staff') order by p.full_name;
end;
$$;
revoke execute on function public.desk_team() from public, anon;
grant execute on function public.desk_team() to authenticated;

-- ---------------------------------------------------------------------------
-- HMA-03 part 2: every role change is recorded, permanently
-- ---------------------------------------------------------------------------
create table public.profile_role_changes (
  id bigint generated always as identity primary key,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  old_role text not null,
  new_role text not null,
  changed_by uuid references auth.users (id) on delete set null,   -- null = done in the Supabase dashboard
  changed_at timestamptz not null default now()
);
alter table public.profile_role_changes enable row level security;
revoke all on public.profile_role_changes from anon, authenticated;
grant select on public.profile_role_changes to authenticated;
create policy "founders read role changes" on public.profile_role_changes
  for select to authenticated using ((select public.is_admin()));

create or replace function public.log_role_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role is distinct from old.role then
    insert into public.profile_role_changes (profile_id, old_role, new_role, changed_by)
    values (new.id, old.role::text, new.role::text, (select auth.uid()));
  end if;
  return new;
end;
$$;
revoke execute on function public.log_role_change() from public, anon, authenticated;
create trigger profiles_log_role_change after update of role on public.profiles
  for each row execute function public.log_role_change();

-- Role changes stay with the founders: profiles are writable only by admins
-- (policy "admins manage profiles"), and a customer's own-profile update
-- can't touch role (protect_profile_fields). Staff get no profile access.

-- ---------------------------------------------------------------------------
-- HMA-02 + HMA-03: Desk tables. Read, add and change for the Desk team;
-- deleting is not possible for anyone signed in.
-- ---------------------------------------------------------------------------
drop policy "team manages ops_clients" on public.ops_clients;
drop policy "team manages ops_jobs" on public.ops_jobs;
drop policy "team reads ops_job_events" on public.ops_job_events;
drop policy "team adds notes" on public.ops_job_events;

create policy "desk team reads ops_clients" on public.ops_clients
  for select to authenticated using ((select public.is_desk_team()));
create policy "desk team adds ops_clients" on public.ops_clients
  for insert to authenticated with check ((select public.is_desk_team()));
create policy "desk team changes ops_clients" on public.ops_clients
  for update to authenticated using ((select public.is_desk_team())) with check ((select public.is_desk_team()));

create policy "desk team reads ops_jobs" on public.ops_jobs
  for select to authenticated using ((select public.is_desk_team()));
create policy "desk team adds ops_jobs" on public.ops_jobs
  for insert to authenticated with check ((select public.is_desk_team()));
create policy "desk team changes ops_jobs" on public.ops_jobs
  for update to authenticated using ((select public.is_desk_team())) with check ((select public.is_desk_team()));

create policy "desk team reads ops_job_events" on public.ops_job_events
  for select to authenticated using ((select public.is_desk_team()));
create policy "desk team adds notes" on public.ops_job_events
  for insert to authenticated with check ((select public.is_desk_team()) and kind = 'note');

revoke delete, truncate on public.ops_clients, public.ops_jobs, public.ops_job_events from authenticated;

-- History can't be removed by deleting its job, even from the dashboard.
alter table public.ops_job_events drop constraint ops_job_events_job_id_fkey;
alter table public.ops_job_events add constraint ops_job_events_job_id_fkey
  foreign key (job_id) references public.ops_jobs (id) on delete restrict;

-- A new kind of history line for edits to money and rating.
alter table public.ops_job_events drop constraint ops_job_events_kind_check;
alter table public.ops_job_events add constraint ops_job_events_kind_check
  check (kind in ('created', 'status', 'worker', 'payment', 'change', 'note'));

-- ---------------------------------------------------------------------------
-- HMA-01: the history records every change to money and rating
-- ---------------------------------------------------------------------------
create or replace function public.ops_rs(p numeric)
returns text language sql immutable set search_path = '' as $$
  select case when p is null then 'not set' else 'Rs ' || trim(to_char(p, 'FM999999990.##')) end;
$$;
revoke execute on function public.ops_rs(numeric) from public, anon, authenticated;

create or replace function public.ops_log_job()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  worker_name text;
  changes text[] := '{}';
  paid_word constant jsonb := '{"cash": "cash", "esewa": "eSewa", "khalti": "Khalti", "bank": "bank", "other": "other"}';
begin
  if tg_op = 'INSERT' then
    insert into public.ops_job_events (job_id, kind, note) values (new.id, 'created', 'Job recorded');
    if new.professional_id is not null then
      select full_name into worker_name from public.professionals where id = new.professional_id;
      insert into public.ops_job_events (job_id, kind, note)
        values (new.id, 'worker', 'Worker: ' || coalesce(worker_name, 'unknown'));
    end if;
    -- Money typed in when the job was recorded is part of the history too.
    if new.quoted_price is not null then changes := changes || ('Quote ' || public.ops_rs(new.quoted_price)); end if;
    if new.final_price is not null then changes := changes || ('Price ' || public.ops_rs(new.final_price)); end if;
    if new.worker_share is not null then changes := changes || ('Worker share ' || public.ops_rs(new.worker_share)); end if;
    if new.collected_by is not null then changes := changes || ('Collected by ' || new.collected_by); end if;
    if new.rating is not null then changes := changes || ('Rating ' || new.rating); end if;
    if cardinality(changes) > 0 then
      insert into public.ops_job_events (job_id, kind, note) values (new.id, 'change', array_to_string(changes, '; '));
    end if;
    if new.amount_received > 0 or new.payment_status = 'waived' then
      insert into public.ops_job_events (job_id, kind, note) values (new.id, 'payment',
        case when new.payment_status = 'waived' then 'Payment waived'
             else 'Received ' || public.ops_rs(new.amount_received) || coalesce(' by ' || new.paid_via, '') end);
    end if;
    return new;
  end if;

  if new.professional_id is distinct from old.professional_id then
    select full_name into worker_name from public.professionals where id = new.professional_id;
    insert into public.ops_job_events (job_id, kind, note) values (new.id, 'worker',
      case when new.professional_id is null then 'Worker removed'
           else 'Worker: ' || coalesce(worker_name, 'unknown') end);
  end if;
  if new.status is distinct from old.status then
    insert into public.ops_job_events (job_id, kind, note) values (new.id, 'status',
      case new.status
        when 'new' then 'Back to new'
        when 'assigned' then 'Worker assigned'
        when 'in_progress' then 'Work started'
        when 'done' then 'Work done'
        when 'cancelled' then 'Cancelled: ' || coalesce(new.cancel_reason, '')
      end);
  end if;

  -- Edits to money and rating, old -> new, in one line.
  if new.quoted_price is distinct from old.quoted_price then
    changes := changes || ('Quote ' || public.ops_rs(old.quoted_price) || ' → ' || public.ops_rs(new.quoted_price));
  end if;
  if new.final_price is distinct from old.final_price then
    changes := changes || ('Price ' || public.ops_rs(old.final_price) || ' → ' || public.ops_rs(new.final_price));
  end if;
  if new.worker_share is distinct from old.worker_share then
    changes := changes || ('Worker share ' || public.ops_rs(old.worker_share) || ' → ' || public.ops_rs(new.worker_share));
  end if;
  if new.paid_via is distinct from old.paid_via and new.amount_received is not distinct from old.amount_received then
    changes := changes || ('Paid by ' || coalesce(paid_word ->> old.paid_via, 'not set') || ' → ' || coalesce(paid_word ->> new.paid_via, 'not set'));
  end if;
  if new.collected_by is distinct from old.collected_by then
    changes := changes || ('Collected by ' || coalesce(old.collected_by, 'not set') || ' → ' || coalesce(new.collected_by, 'not set'));
  end if;
  if new.rating is distinct from old.rating then
    changes := changes || ('Rating ' || coalesce(old.rating::text, 'not set') || ' → ' || coalesce(new.rating::text, 'not set'));
  end if;
  if cardinality(changes) > 0 then
    insert into public.ops_job_events (job_id, kind, note) values (new.id, 'change', array_to_string(changes, '; '));
  end if;

  if new.amount_received is distinct from old.amount_received
     or new.payment_status is distinct from old.payment_status then
    insert into public.ops_job_events (job_id, kind, note) values (new.id, 'payment',
      case when new.payment_status = 'waived' then 'Payment waived'
           else 'Received ' || public.ops_rs(new.amount_received) || coalesce(' by ' || new.paid_via, '') end);
  end if;
  return new;
end;
$$;
revoke execute on function public.ops_log_job() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- HMA-03 part 3: what staff may see and do with workers
-- ---------------------------------------------------------------------------
-- Staff see the worker list and trades (needed to send someone), but never
-- the private table (bank and wallet numbers, citizenship number, documents).
create policy "staff read professionals" on public.professionals
  for select to authenticated using ((select public.is_staff()));
create policy "staff read professional_services" on public.professional_services
  for select to authenticated using ((select public.is_staff()));

-- Only the Desk's own notes about each worker: no payout or ID details.
create or replace function public.desk_worker_notes()
returns table (professional_id uuid, admin_notes text, reference_name text, reference_phone text, reference_relation text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_desk_team() then
    raise exception 'Only team accounts can do this.' using errcode = '42501';
  end if;
  return query
    select pp.professional_id, pp.admin_notes, pp.reference_name, pp.reference_phone, pp.reference_relation
    from public.professional_private pp;
end;
$$;
revoke execute on function public.desk_worker_notes() from public, anon;
grant execute on function public.desk_worker_notes() to authenticated;

-- Adding or changing a worker from the Desk, all in one step. The rules:
--   * workers who use the Pro app are checked in the app's own review, so the
--     Desk never changes their check status;
--   * only founders change the name or number of a Pro app worker;
--   * the trades, notes and references are saved together or not at all.
create or replace function public.desk_save_worker(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  worker public.professionals;
  worker_id uuid := nullif(p ->> 'id', '')::uuid;
  v_name text := trim(coalesce(p ->> 'full_name', ''));
  v_phone text := nullif(trim(coalesce(p ->> 'phone', '')), '');
  v_area text := nullif(trim(coalesce(p ->> 'area', '')), '');
  v_status public.verification_status := coalesce(nullif(p ->> 'verification_status', ''), 'pending')::public.verification_status;
  v_available boolean := coalesce((p ->> 'is_available')::boolean, true);
begin
  if not public.is_desk_team() then
    raise exception 'Only team accounts can do this.' using errcode = '42501';
  end if;
  if length(v_name) not between 2 and 120 then
    raise exception 'Write the worker''s full name.' using errcode = 'P0001';
  end if;
  if v_phone is null then
    raise exception 'Write the worker''s mobile number.' using errcode = 'P0001';
  end if;

  if worker_id is null then
    insert into public.professionals (full_name, phone, area, verification_status, is_available)
    values (v_name, v_phone, v_area, v_status, v_available)
    returning * into worker;
  else
    select * into worker from public.professionals where id = worker_id for update;
    if not found then
      raise exception 'That worker was not found.' using errcode = 'P0001';
    end if;
    if worker.user_id is not null and not public.is_admin()
       and (v_name is distinct from worker.full_name or v_phone is distinct from worker.phone) then
      raise exception 'Only the founders can change the name or number of a worker who uses the Pro app.' using errcode = 'P0001';
    end if;
    update public.professionals set
      full_name = v_name,
      phone = case when worker.user_id is null then v_phone else phone end,
      area = v_area,
      is_available = v_available,
      verification_status = case when worker.user_id is null then v_status else verification_status end
    where id = worker.id
    returning * into worker;
  end if;

  delete from public.professional_services where professional_id = worker.id;
  insert into public.professional_services (professional_id, service_id)
    select worker.id, s.id from public.services s
    where s.id in (select jsonb_array_elements_text(coalesce(p -> 'trades', '[]'))::uuid);

  insert into public.professional_private (professional_id, admin_notes, reference_name, reference_relation, reference_phone)
  values (worker.id, nullif(trim(coalesce(p ->> 'notes', '')), ''), nullif(trim(coalesce(p ->> 'reference_name', '')), ''),
          nullif(trim(coalesce(p ->> 'reference_relation', '')), ''), nullif(trim(coalesce(p ->> 'reference_phone', '')), ''))
  on conflict (professional_id) do update set
    admin_notes = excluded.admin_notes, reference_name = excluded.reference_name,
    reference_relation = excluded.reference_relation, reference_phone = excluded.reference_phone;

  return worker.id;
end;
$$;
revoke execute on function public.desk_save_worker(jsonb) from public, anon;
grant execute on function public.desk_save_worker(jsonb) to authenticated;
