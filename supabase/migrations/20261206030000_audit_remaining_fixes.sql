-- Security fixes for every remaining finding of the two 6 December 2026 audits
-- that the database can fix. Each part says the problem, its cause and the fix.
--
--   HMA-04  Desk data needs two-step sign-in (an authenticator app code)
--   HMA-07  one payment transaction ID can't be claimed for two bookings
--   HMA-08  on jobs without a fixed price the customer approves the price
--   HMA-09  a worker joining the Pro app is recorded for the team to check
--   HMA-13  document storage takes only the four expected photos
--   R2-02   staff can't change a Pro app worker's trades, area or references,
--           or remove notes; every worker change is logged
--   R2-03   moving a job to another client, or rewriting it, is logged
--   R2-04   the role-change log survives deleting an account
--   R2-05   only founders can let a stopped worker work again
--   R2-06   staff see only the worker details they need, and no team emails
--   I-1     unused table permissions removed
--   I-2     start codes come from a cryptographic random source

-- ===========================================================================
-- HMA-04: Desk data needs two-step sign-in
-- ===========================================================================
-- Problem: anyone who could read a team member's email could sign in to the
-- Desk and see every client and worker. Cause: sign-in was one step (an email
-- code) and the database only checked the role. Fix: the database also checks
-- that this sign-in passed a second step (Supabase calls it "aal2": a code
-- from an authenticator app). desk_role() still answers at one step, so the
-- Desk can show the "set up two-step sign-in" screen.
create or replace function public.is_desk_team()
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  return coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
     and exists (
       select 1 from public.profiles
       where id = (select auth.uid()) and role::text in ('admin', 'staff')
     );
end;
$$;
revoke execute on function public.is_desk_team() from public, anon;
grant execute on function public.is_desk_team() to authenticated;

-- ===========================================================================
-- R2-04: the role-change log survives deleting an account
-- ===========================================================================
-- Problem: deleting an account deleted its role-change history. Cause: the
-- log was linked to the profile "on delete cascade". Fix: no cascading links;
-- the email is copied into each row so it still says who it was.
alter table public.profile_role_changes drop constraint if exists profile_role_changes_profile_id_fkey;
alter table public.profile_role_changes drop constraint if exists profile_role_changes_changed_by_fkey;
alter table public.profile_role_changes add column if not exists email text;
update public.profile_role_changes r set email = p.email
from public.profiles p where p.id = r.profile_id and r.email is null;

create or replace function public.log_role_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role is distinct from old.role then
    insert into public.profile_role_changes (profile_id, email, old_role, new_role, changed_by)
    values (new.id, new.email, old.role::text, new.role::text, (select auth.uid()));
  end if;
  return new;
end;
$$;
revoke execute on function public.log_role_change() from public, anon, authenticated;

-- ===========================================================================
-- R2-06: staff see the worker details they need, and no team emails
-- ===========================================================================
-- Problem: staff could read every column of every worker (the app applicant's
-- "about", review notes, rejection reason), every worker's references, and
-- the founders' email addresses. Cause: staff were given whole-table read
-- access to professionals. Fix: no table access for staff; the Desk reads
-- workers through desk_workers(), which returns only what it shows.
drop policy if exists "staff read professionals" on public.professionals;
drop policy if exists "staff read professional_services" on public.professional_services;

-- When a worker linked a Pro app account (HMA-09, below).
alter table public.professionals add column if not exists linked_at timestamptz;

create or replace function public.desk_workers()
returns table (
  id uuid, full_name text, phone text, area text, verification_status text,
  is_available boolean, has_app boolean, created_at timestamptz, linked_at timestamptz, trades uuid[]
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_desk_team() then
    raise exception 'Only team accounts can do this.' using errcode = '42501';
  end if;
  return query
    select w.id, w.full_name, w.phone, w.area, w.verification_status::text, w.is_available,
           w.user_id is not null, w.created_at, w.linked_at,
           coalesce((select array_agg(ps.service_id) from public.professional_services ps
                     where ps.professional_id = w.id), '{}')
    from public.professionals w
    order by w.full_name;
end;
$$;
revoke execute on function public.desk_workers() from public, anon;
grant execute on function public.desk_workers() to authenticated;

-- References of Pro app workers are the applicant's own contacts; only the
-- founders, who review applications, see them.
create or replace function public.desk_worker_notes()
returns table (professional_id uuid, admin_notes text, reference_name text, reference_phone text, reference_relation text)
language plpgsql stable security definer set search_path = '' as $$
declare
  founder boolean := public.is_admin();
begin
  if not public.is_desk_team() then
    raise exception 'Only team accounts can do this.' using errcode = '42501';
  end if;
  return query
    select pp.professional_id, pp.admin_notes,
           case when founder or w.user_id is null then pp.reference_name end,
           case when founder or w.user_id is null then pp.reference_phone end,
           case when founder or w.user_id is null then pp.reference_relation end
    from public.professional_private pp
    join public.professionals w on w.id = pp.professional_id;
end;
$$;
revoke execute on function public.desk_worker_notes() from public, anon;
grant execute on function public.desk_worker_notes() to authenticated;

-- Names for the history. Emails only for the founders.
create or replace function public.desk_team()
returns table (id uuid, full_name text, email text, role text)
language plpgsql stable security definer set search_path = '' as $$
declare
  founder boolean := public.is_admin();
begin
  if not public.is_desk_team() then
    raise exception 'Only team accounts can do this.' using errcode = '42501';
  end if;
  return query
    select p.id, p.full_name, case when founder then p.email end, p.role::text from public.profiles p
    where p.role::text in ('admin', 'staff') order by p.full_name;
end;
$$;
revoke execute on function public.desk_team() from public, anon;
grant execute on function public.desk_team() to authenticated;

-- ===========================================================================
-- R2-02 / HMA-09: a permanent log of worker changes
-- ===========================================================================
-- Problem: worker edits (trades, status, notes, references) left no trace, so
-- review evidence could be erased silently. Fix: every Desk save and every
-- link to a Pro app account writes a line here: who, when, old -> new. Only
-- the founders read it; nobody signed in can add, change or delete lines.
-- (No link to professionals, so the log outlives a deleted worker.)
create table if not exists public.desk_worker_events (
  id bigint generated always as identity primary key,
  professional_id uuid not null,
  note text not null,
  created_by uuid,                        -- null: done by the system (for example, linking)
  created_at timestamptz not null default now()
);
create index if not exists desk_worker_events_worker_idx on public.desk_worker_events (professional_id, id);
alter table public.desk_worker_events enable row level security;
revoke all on public.desk_worker_events from anon, authenticated;
grant select on public.desk_worker_events to authenticated;
drop policy if exists "founders read worker history" on public.desk_worker_events;
create policy "founders read worker history" on public.desk_worker_events
  for select to authenticated using ((select public.is_admin()) and (select public.is_desk_team()));

-- A short, quoted copy of a text for the logs.
create or replace function public.log_text(p text)
returns text language sql immutable set search_path = '' as $$
  select case when p is null or trim(p) = '' then 'empty'
              else '"' || left(trim(p), 200) || case when length(trim(p)) > 200 then '…' else '' end || '"' end;
$$;
revoke execute on function public.log_text(text) from public, anon, authenticated;

create or replace function public.trade_names(p uuid[])
returns text language sql stable set search_path = '' as $$
  select coalesce((select string_agg(s.name, ', ' order by s.name) from public.services s where s.id = any(p)), 'none');
$$;
revoke execute on function public.trade_names(uuid[]) from public, anon, authenticated;

-- ===========================================================================
-- R2-02 + R2-05: what each role may change about a worker
-- ===========================================================================
-- Rules (founders can change everything the Desk shows):
--   * Pro app workers: staff may change availability and add to the notes.
--     Name, number, area, trades and references stay as the founders set
--     them, and existing notes can't be removed (R2-02). The check status of
--     a Pro app worker is set in the app's review, never here.
--   * A stopped worker can only be started again by a founder (R2-05).
--     Staff can still stop someone in an emergency.
--   * The founder-check mark from 20261206020000 works as before.
--   * Everything is saved in one step, and logged.
-- A key left out of p keeps the saved value (the Desk leaves out the
-- references it doesn't show to staff).
create or replace function public.desk_save_worker(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  worker public.professionals;
  priv public.professional_private;
  worker_id uuid := nullif(p ->> 'id', '')::uuid;
  v_name text := trim(coalesce(p ->> 'full_name', ''));
  v_phone text := nullif(trim(coalesce(p ->> 'phone', '')), '');
  v_area text := nullif(trim(coalesce(p ->> 'area', '')), '');
  v_status public.verification_status := coalesce(nullif(p ->> 'verification_status', ''), 'pending')::public.verification_status;
  v_available boolean := coalesce((p ->> 'is_available')::boolean, true);
  v_notes text;
  v_ref_name text;
  v_ref_relation text;
  v_ref_phone text;
  v_trades uuid[];
  old_trades uuid[] := '{}';
  founder boolean := public.is_admin();
  app_worker boolean := false;
  changes text[] := '{}';
  status_word constant jsonb := '{"pending": "Not checked yet", "verified": "Checked", "suspended": "Stopped"}';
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

  if worker_id is not null then
    select * into worker from public.professionals where id = worker_id for update;
    if not found then
      raise exception 'That worker was not found.' using errcode = 'P0001';
    end if;
    app_worker := worker.user_id is not null;
    select * into priv from public.professional_private where professional_id = worker.id;
    select coalesce(array_agg(service_id order by service_id), '{}') into old_trades
    from public.professional_services where professional_id = worker.id;
  end if;

  -- What the request asks for; a missing key keeps the saved value.
  if p ? 'trades' then
    select coalesce(array_agg(distinct s.id order by s.id), '{}') into v_trades
    from public.services s
    where s.id in (select jsonb_array_elements_text(coalesce(p -> 'trades', '[]'))::uuid);
  else
    v_trades := old_trades;
  end if;
  v_notes := case when p ? 'notes' then nullif(trim(coalesce(p ->> 'notes', '')), '') else priv.admin_notes end;
  v_ref_name := case when p ? 'reference_name' then nullif(trim(coalesce(p ->> 'reference_name', '')), '') else priv.reference_name end;
  v_ref_relation := case when p ? 'reference_relation' then nullif(trim(coalesce(p ->> 'reference_relation', '')), '') else priv.reference_relation end;
  v_ref_phone := case when p ? 'reference_phone' then nullif(trim(coalesce(p ->> 'reference_phone', '')), '') else priv.reference_phone end;

  if worker_id is not null and not founder then
    if app_worker then
      if v_name is distinct from worker.full_name or v_phone is distinct from worker.phone then
        raise exception 'Only the founders can change the name or number of a worker who uses the Pro app.' using errcode = 'P0001';
      end if;
      if v_area is distinct from worker.area or v_trades is distinct from old_trades
         or v_ref_name is distinct from priv.reference_name
         or v_ref_relation is distinct from priv.reference_relation
         or v_ref_phone is distinct from priv.reference_phone then
        raise exception 'For a worker who uses the Pro app, staff can change only “Available for jobs” and add to the notes. Ask a founder for other changes.' using errcode = 'P0001';
      end if;
      if priv.admin_notes is not null
         and (v_notes is null or left(v_notes, length(priv.admin_notes)) <> priv.admin_notes) then
        raise exception 'Staff can add to the notes of a worker who uses the Pro app, but not remove what is there.' using errcode = 'P0001';
      end if;
    elsif worker.verification_status = 'suspended' and v_status <> 'suspended' then
      raise exception 'Only the founders can let a stopped worker take jobs again.' using errcode = 'P0001';
    end if;
  end if;

  if worker_id is null then
    insert into public.professionals (full_name, phone, area, verification_status, is_available, verified_by_founder)
    values (v_name, v_phone, v_area, v_status, v_available, founder and v_status = 'verified')
    returning * into worker;
    changes := changes || ('Worker added: ' || (status_word ->> v_status::text)
      || '; trades ' || public.trade_names(v_trades) || case when v_available then '' else '; away' end);
  else
    if v_name is distinct from worker.full_name then
      changes := changes || ('Name ' || public.log_text(worker.full_name) || ' → ' || public.log_text(v_name));
    end if;
    if not app_worker and v_phone is distinct from worker.phone then
      changes := changes || ('Phone ' || coalesce(worker.phone, 'not set') || ' → ' || v_phone);
    end if;
    if v_area is distinct from worker.area then
      changes := changes || ('Area ' || public.log_text(worker.area) || ' → ' || public.log_text(v_area));
    end if;
    if not app_worker and v_status is distinct from worker.verification_status then
      changes := changes || ('Status ' || (status_word ->> worker.verification_status::text) || ' → ' || (status_word ->> v_status::text));
    end if;
    if v_available is distinct from worker.is_available then
      changes := changes || case when v_available then 'Available for jobs again' else 'Marked away' end;
    end if;
    if v_trades is distinct from old_trades then
      changes := changes || ('Trades ' || public.trade_names(old_trades) || ' → ' || public.trade_names(v_trades));
    end if;

    update public.professionals set
      full_name = v_name,
      phone = case when worker.user_id is null then v_phone else phone end,
      area = v_area,
      is_available = v_available,
      verification_status = case when worker.user_id is null then v_status else verification_status end,
      verified_by_founder = case
        when worker.user_id is not null then verified_by_founder
        when founder then v_status = 'verified'
        when v_status is distinct from worker.verification_status or v_phone is distinct from worker.phone then false
        else verified_by_founder
      end
    where id = worker.id
    returning * into worker;
  end if;

  if v_trades is distinct from old_trades then
    delete from public.professional_services where professional_id = worker.id;
    insert into public.professional_services (professional_id, service_id)
      select worker.id, unnest(v_trades);
  end if;

  if v_notes is distinct from priv.admin_notes then
    changes := changes || ('Notes ' || public.log_text(priv.admin_notes) || ' → ' || public.log_text(v_notes));
  end if;
  if v_ref_name is distinct from priv.reference_name or v_ref_relation is distinct from priv.reference_relation
     or v_ref_phone is distinct from priv.reference_phone then
    changes := changes || ('Reference ' || public.log_text(concat_ws(', ', priv.reference_name, priv.reference_relation, priv.reference_phone))
      || ' → ' || public.log_text(concat_ws(', ', v_ref_name, v_ref_relation, v_ref_phone)));
  end if;

  insert into public.professional_private (professional_id, admin_notes, reference_name, reference_relation, reference_phone)
  values (worker.id, v_notes, v_ref_name, v_ref_relation, v_ref_phone)
  on conflict (professional_id) do update set
    admin_notes = excluded.admin_notes, reference_name = excluded.reference_name,
    reference_relation = excluded.reference_relation, reference_phone = excluded.reference_phone;

  if cardinality(changes) > 0 then
    insert into public.desk_worker_events (professional_id, note, created_by)
    values (worker.id, left(array_to_string(changes, '; '), 4000), (select auth.uid()));
  end if;
  return worker.id;
end;
$$;
revoke execute on function public.desk_save_worker(jsonb) from public, anon;
grant execute on function public.desk_save_worker(jsonb) to authenticated;

-- ===========================================================================
-- HMA-09 (what was left after R2-01): joining the Pro app is recorded
-- ===========================================================================
-- Problem: if the team saved a wrong number, or a SIM changed hands, a
-- stranger who signs in with that number takes over the worker's record, and
-- nobody is told. R2-01 already stops a staff check from carrying over. Fix:
-- the link time is saved and logged, and the Desk shows "joined the Pro app:
-- check it's them" so the team phones the worker and confirms.
create or replace function public.link_professional_account(p_user_id uuid, p_phone text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.professionals;
  reset boolean;
begin
  if public.normalize_phone(p_phone) is null
     or exists (select 1 from public.professionals where user_id = p_user_id) then
    return;
  end if;
  select * into target from public.professionals
  where user_id is null and public.normalize_phone(phone) = public.normalize_phone(p_phone)
  limit 1
  for update;
  if not found then
    return;
  end if;
  reset := target.verification_status = 'verified' and not target.verified_by_founder;

  update public.professionals
  set user_id = p_user_id,
      verification_status = case when reset then 'pending'::public.verification_status else verification_status end,
      verified_at = case when reset then null else verified_at end,
      -- From now on the Pro app's own review decides.
      verified_by_founder = false,
      linked_at = now()
  where id = target.id;

  insert into public.desk_worker_events (professional_id, note, created_by)
  values (target.id,
          'Joined the Pro app with this phone number. Phone them to check it is really them.'
            || case when reset then ' Their check was set by staff, so it went back to “Not checked yet” for a founder to review.' else '' end,
          null);
end;
$$;
revoke execute on function public.link_professional_account(uuid, text) from public, anon, authenticated;

-- ===========================================================================
-- R2-03: moving a job to another client, or rewriting it, is logged
-- ===========================================================================
-- Problem: a job's client, trade, problem, place, time and urgency could be
-- changed with no history line, so who owes what could be rewritten silently.
-- Cause: the history trigger only watched worker, status and money (HMA-01).
-- Fix: those changes are logged too, old -> new, in the same "change" line.
create or replace function public.ops_when(p timestamptz)
returns text language sql stable set search_path = '' as $$
  select case when p is null then 'not set'
              else trim(to_char(p at time zone 'Asia/Kathmandu', 'FMDD Mon YYYY, FMHH12:MI AM')) end;
$$;
revoke execute on function public.ops_when(timestamptz) from public, anon, authenticated;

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

  -- What the job is (R2-03), old -> new.
  if new.client_id is distinct from old.client_id then
    changes := changes || ('Client ' || coalesce((select name from public.ops_clients where id = old.client_id), 'unknown')
      || ' → ' || coalesce((select name from public.ops_clients where id = new.client_id), 'unknown'));
  end if;
  if new.service_id is distinct from old.service_id then
    changes := changes || ('Trade ' || coalesce((select name from public.services where id = old.service_id), 'not set')
      || ' → ' || coalesce((select name from public.services where id = new.service_id), 'not set'));
  end if;
  if new.problem is distinct from old.problem then
    changes := changes || ('Problem ' || public.log_text(old.problem) || ' → ' || public.log_text(new.problem));
  end if;
  if new.location is distinct from old.location then
    changes := changes || ('Place ' || public.log_text(old.location) || ' → ' || public.log_text(new.location));
  end if;
  if new.scheduled_for is distinct from old.scheduled_for then
    changes := changes || ('Time ' || public.ops_when(old.scheduled_for) || ' → ' || public.ops_when(new.scheduled_for));
  end if;
  if new.urgency is distinct from old.urgency then
    changes := changes || ('Urgency ' || old.urgency || ' → ' || new.urgency);
  end if;

  -- Edits to money and rating, old -> new (HMA-01).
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
    insert into public.ops_job_events (job_id, kind, note) values (new.id, 'change', left(array_to_string(changes, '; '), 2000));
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

-- ===========================================================================
-- HMA-07: one payment transaction ID can't be claimed for two bookings
-- ===========================================================================
-- Problem: a customer could pay once and give the same eSewa/Khalti/bank
-- transaction ID for several bookings. Cause: the ID was only checked for
-- length. Fix: an ID already given for another booking (same payment method)
-- is refused. A function check, not a unique index, because older payments
-- may already hold repeats, which the team should look at rather than lose.
create index if not exists payments_reference_idx
  on public.payments (method, upper(trim(provider_reference)))
  where provider_reference is not null;

create or replace function public.payment_reference_used(p_booking_id uuid, p_method public.payment_method, p_reference text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_reference is null or trim(p_reference) = '' then
    return false;
  end if;
  -- Two bookings sending the same ID at the same moment wait for each other.
  perform pg_advisory_xact_lock(hashtext('payment-ref:' || p_method::text || ':' || upper(trim(p_reference))));
  return exists (
    select 1 from public.payments
    where method = p_method
      and provider_reference is not null
      and upper(trim(provider_reference)) = upper(trim(p_reference))
      and booking_id <> p_booking_id
  );
end;
$$;
revoke execute on function public.payment_reference_used(uuid, public.payment_method, text) from public, anon, authenticated;

create or replace function public.submit_advance_payment(
  p_booking_id uuid, p_method public.payment_method, p_reference text
)
returns public.payments language plpgsql security definer set search_path = '' as $$
declare
  booking public.bookings;
  existing public.payments;
  result public.payments;
begin
  -- The parent booking is the shared lock for concurrent reports. A retry
  -- updates the one pending deposit instead of creating a second deposit.
  select * into booking from public.bookings
  where id = p_booking_id and customer_id = auth.uid() for update;
  if not found or booking.status <> 'requested' or booking.deposit_amount <= 0 then
    raise exception 'This booking does not need an advance payment.' using errcode = 'P0001';
  end if;
  if p_method is null or p_method = 'cash' then
    raise exception 'The advance is paid online. Please choose eSewa, Khalti, IME Pay or bank.' using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_reference, ''))) not between 4 and 64 then
    raise exception 'Please enter the transaction ID from your payment app.' using errcode = 'P0001';
  end if;
  if public.payment_reference_used(p_booking_id, p_method, p_reference) then
    raise exception 'This transaction ID was already given for another booking. Please check it, or call us if you think this is a mistake.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.payments where booking_id = p_booking_id and kind = 'deposit' and status = 'paid') then
    raise exception 'The advance for this booking is already paid.' using errcode = 'P0001';
  end if;
  select * into existing from public.payments
  where booking_id = p_booking_id and kind = 'deposit' and status = 'pending'
  order by created_at desc limit 1 for update;
  if found then
    update public.payments set method = p_method, provider_reference = trim(p_reference), created_at = now()
    where id = existing.id returning * into result;
  else
    insert into public.payments (booking_id, kind, method, amount, status, provider_reference)
    values (p_booking_id, 'deposit', p_method, booking.deposit_amount, 'pending', trim(p_reference))
    returning * into result;
  end if;
  return result;
end;
$$;

-- ===========================================================================
-- HMA-08: on jobs without a fixed price, the customer approves the price
-- ===========================================================================
-- Problem: for "visit and quote" jobs the professional typed the final price
-- and the job closed at once, with no word from the customer. Cause:
-- complete_job() took the professional's price as final. Fix: the price is
-- sent to the customer like an extra part ("Price for the work"). The job
-- closes only after the customer approves it in their app. The team can
-- still set a price directly. Commission stays on the job price.
alter table public.extra_parts add column if not exists is_work_price boolean not null default false;

create or replace function public.complete_job(
  p_booking_id uuid,
  p_price numeric default null,
  p_balance_method public.payment_method default null,
  p_balance_reference text default null
)
returns public.bookings
language plpgsql
security definer
set search_path = ''
as $$
declare
  booking public.bookings := public.lock_job(p_booking_id);
  team boolean := public.is_admin();
  work_price public.extra_parts;
  final_price numeric(10, 2);
  parts numeric(10, 2);
  paid numeric(10, 2);
  balance numeric(10, 2);
  result public.bookings;
begin
  if booking.status <> 'in_progress' then
    raise exception 'Only a started job can be marked done.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.extra_parts where booking_id = booking.id and status = 'pending' and is_work_price) then
    raise exception 'The customer has not approved the price yet. Ask them to open their app.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.extra_parts where booking_id = booking.id and status = 'pending') then
    raise exception 'The customer has not answered about an extra part yet.' using errcode = 'P0001';
  end if;

  if booking.price is null then
    select * into work_price from public.extra_parts
    where booking_id = booking.id and is_work_price and status = 'approved'
    order by decided_at desc nulls last limit 1;
    if work_price.id is null and not team then
      -- First step: send the price to the customer. Nothing else changes yet.
      if p_price is null or p_price < 0 or p_price > 1000000 then
        raise exception 'Please enter the agreed price for this job.' using errcode = 'P0001';
      end if;
      insert into public.extra_parts (booking_id, description, amount, is_work_price)
      values (booking.id, 'Price for the work', round(p_price, 2), true);
      perform public.log_booking_note(booking.id, format('Professional asked the customer to approve the price: Rs %s', round(p_price, 2)));
      return booking;
    end if;
  end if;
  -- The team can still set or correct the price itself.
  final_price := case
    when p_price is not null and team then p_price
    when booking.price is not null then booking.price
    when work_price.id is not null then work_price.amount
    else p_price
  end;
  if final_price is null or final_price < 0 or final_price > 1000000 then
    raise exception 'Please enter the agreed price for this job.' using errcode = 'P0001';
  end if;

  select coalesce(sum(amount), 0) into parts
  from public.extra_parts where booking_id = booking.id and status = 'approved' and not is_work_price;
  select coalesce(sum(amount), 0) into paid
  from public.payments where booking_id = booking.id and status = 'paid' and kind in ('deposit', 'balance', 'extra_parts');
  balance := final_price + booking.urgent_fee + parts - paid;

  if balance > 0 then
    if p_balance_method is null then
      raise exception 'Please choose how the customer paid the rest.' using errcode = 'P0001';
    end if;
    if p_balance_method <> 'cash' and length(trim(coalesce(p_balance_reference, ''))) not between 4 and 64 then
      raise exception 'Please enter the transaction ID of the online payment.' using errcode = 'P0001';
    end if;
    if p_balance_method <> 'cash' and public.payment_reference_used(booking.id, p_balance_method, p_balance_reference) then
      raise exception 'This transaction ID was already given for another booking. Please check it with the customer.' using errcode = 'P0001';
    end if;
    insert into public.payments (booking_id, kind, method, amount, status, provider_reference, paid_at)
    values (
      booking.id, 'balance', p_balance_method, balance,
      case when p_balance_method = 'cash' then 'paid'::public.payment_status else 'pending'::public.payment_status end,
      nullif(trim(p_balance_reference), ''),
      case when p_balance_method = 'cash' then now() end
    );
  elsif balance < 0 then
    perform public.log_booking_note(booking.id, format('Advance is Rs %s more than the bill: refund due', -balance));
  end if;

  -- The approved price becomes the job price. Its approval line is removed
  -- so it is never counted twice as a part; the booking history keeps it.
  if work_price.id is not null then
    perform public.log_booking_note(booking.id, format('Customer approved the price: Rs %s', work_price.amount));
    delete from public.extra_parts where booking_id = booking.id and is_work_price and status = 'approved';
  end if;

  update public.bookings set status = 'completed', price = final_price where id = booking.id returning * into result;
  return result;
end;
$$;

-- The professional's job list shows which part is the price for the work.
create or replace function public.my_jobs()
returns table (
  booking_id uuid,
  status public.booking_status,
  slot_start timestamptz,
  slot_end timestamptz,
  is_urgent boolean,
  service_name text,
  task_name text,
  task_name_ne text,
  description text,
  area text,
  landmark text,
  address_details text,
  customer_name text,
  customer_phone text,
  price numeric,
  urgent_fee numeric,
  paid numeric,
  start_locked boolean,
  extra_parts jsonb,
  completed_at timestamptz,
  latitude double precision,
  longitude double precision
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    b.id, b.status, b.slot_start, b.slot_end, b.is_urgent, s.name, t.name, t.name_ne, b.description,
    a.area,
    case when active then a.landmark end,
    case when active then a.details end,
    case when active then c.full_name end,
    case when active then coalesce(b.contact_phone, c.phone) end,
    b.price, b.urgent_fee,
    (select coalesce(sum(p.amount), 0) from public.payments p
      where p.booking_id = b.id and p.status = 'paid' and p.kind in ('deposit', 'balance', 'extra_parts')),
    b.start_code_attempts >= 5,
    coalesce((select jsonb_agg(jsonb_build_object(
        'id', x.id, 'description', x.description, 'amount', x.amount, 'status', x.status,
        'is_work_price', x.is_work_price) order by x.created_at)
      from public.extra_parts x where x.booking_id = b.id), '[]'::jsonb),
    b.completed_at,
    case when active then a.latitude end,
    case when active then a.longitude end
  from public.bookings b
  cross join lateral (select b.status in ('assigned', 'on_the_way', 'in_progress') as active) flags
  join public.services s on s.id = b.service_id
  left join public.service_tasks t on t.id = b.task_id
  join public.addresses a on a.id = b.address_id
  join public.profiles c on c.id = b.customer_id
  where b.professional_id = public.my_professional_id()
    and (active or (b.status = 'completed' and b.completed_at > now() - interval '30 days'))
  order by active desc, b.slot_start;
$$;
revoke execute on function public.my_jobs() from public, anon;
grant execute on function public.my_jobs() to authenticated;

-- ===========================================================================
-- I-2: start codes from a cryptographic random source
-- ===========================================================================
-- random() is predictable in theory; gen_random_uuid() uses the system's
-- secure random source. 48 random bits of a version-4 UUID, as 4 digits.
create or replace function public.new_start_code()
returns text language sql volatile set search_path = '' as $$
  select lpad(((('x' || left(replace(gen_random_uuid()::text, '-', ''), 12))::bit(48)::bigint) % 10000)::text, 4, '0');
$$;
revoke execute on function public.new_start_code() from public, anon, authenticated;
alter table public.bookings alter column start_code set default public.new_start_code();

create or replace function public.prepare_new_booking()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.is_admin() or current_user <> 'authenticated' then
    return new;
  end if;

  new.status := 'requested';
  new.professional_id := null;
  new.price := (select s.base_price from public.services s where s.id = new.service_id);
  new.deposit_amount := 0;
  new.start_code := public.new_start_code();
  new.assigned_at := null;
  new.started_at := null;
  new.completed_at := null;
  new.cancelled_at := null;
  new.cancelled_by := null;
  new.cancel_reason := null;
  return new;
end;
$$;
revoke execute on function public.prepare_new_booking() from public, anon, authenticated;
-- The trigger runs as the customer, so it needs to call the generator.
grant execute on function public.new_start_code() to authenticated;

-- ===========================================================================
-- HMA-13: document storage takes only the four expected photos
-- ===========================================================================
-- Problem: any signed-in account (any customer) could upload unlimited files
-- under any name into its own folder, and fill the free 1 GB of storage.
-- Cause: the rules only checked the folder. Fix: only the four document
-- names the Pro app uses, and only for someone with a worker application
-- that isn't stopped. So each account holds at most four photos of 6 MB.
create or replace function public.can_upload_documents()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.professionals
    where user_id = (select auth.uid()) and verification_status <> 'suspended'
  );
$$;
revoke execute on function public.can_upload_documents() from public, anon;
grant execute on function public.can_upload_documents() to authenticated;

do $$
begin
  if not exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'objects') then
    return;
  end if;
  execute 'drop policy if exists "professionals add own documents" on storage.objects';
  execute 'drop policy if exists "professionals replace own documents" on storage.objects';
  execute $sql$
    create policy "professionals add own documents" on storage.objects
      for insert to authenticated
      with check (bucket_id = 'professional-documents'
                  and name in ((select auth.uid())::text || '/citizenship_front.jpg',
                               (select auth.uid())::text || '/citizenship_back.jpg',
                               (select auth.uid())::text || '/selfie.jpg',
                               (select auth.uid())::text || '/police_report.jpg')
                  and (select public.can_upload_documents()))
  $sql$;
  execute $sql$
    create policy "professionals replace own documents" on storage.objects
      for update to authenticated
      using (bucket_id = 'professional-documents'
             and (storage.foldername(name))[1] = (select auth.uid())::text)
      with check (bucket_id = 'professional-documents'
                  and name in ((select auth.uid())::text || '/citizenship_front.jpg',
                               (select auth.uid())::text || '/citizenship_back.jpg',
                               (select auth.uid())::text || '/selfie.jpg',
                               (select auth.uid())::text || '/police_report.jpg')
                  and (select public.can_upload_documents()))
  $sql$;
end;
$$;

-- ===========================================================================
-- I-1: unused table permissions removed
-- ===========================================================================
-- Supabase's defaults give the app's roles every table privilege, including
-- TRUNCATE, TRIGGER and REFERENCES, which the app never uses. Row rules
-- already protect each row; removing these is extra protection.
do $$
declare
  t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('revoke truncate, trigger, references on public.%I from anon, authenticated', t.tablename);
  end loop;
end;
$$;
alter default privileges in schema public revoke truncate, trigger, references on tables from anon, authenticated;
