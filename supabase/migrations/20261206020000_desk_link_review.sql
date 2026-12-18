-- Security fix from the second audit, 6 December 2026 (finding R2-01, high).
--
-- Problem: staff can mark a Desk worker (no app account) as checked. When
-- someone later signs in to the Pro app with that worker's phone number,
-- link_professional_account() joins the two and the person kept "verified",
-- so they received app jobs (customer address and phone) without the app's
-- document review or a founder's approval.
-- Cause: the link copied the Desk check status, and the database did not
-- know whether a founder or staff had set it. The staff role (added the same
-- day) made it reachable by people other than the founders.
-- Fix: the database records whether the current "checked" status came from a
-- founder. On linking, only a founder's check carries over; otherwise the
-- worker becomes "pending" and goes through the normal Pro app application
-- and founder review. Staff can still check workers for Desk (phone) jobs.

alter table public.professionals
  add column verified_by_founder boolean not null default false;

comment on column public.professionals.verified_by_founder is
  'Desk workers only: true when the current verified status was set by a founder (admin). Read by link_professional_account().';

-- Desk workers already checked before any staff account existed were checked
-- by a founder. If a staff account already exists, nothing is assumed: those
-- workers go through the app review if they ever link an account.
update public.professionals
set verified_by_founder = true
where user_id is null
  and verification_status = 'verified'
  and not exists (select 1 from public.profiles where role::text = 'staff');

-- ---------------------------------------------------------------------------
-- Linking: only a founder's check carries over to the Pro app
-- ---------------------------------------------------------------------------
create or replace function public.link_professional_account(p_user_id uuid, p_phone text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.normalize_phone(p_phone) is null
     or exists (select 1 from public.professionals where user_id = p_user_id) then
    return;
  end if;
  update public.professionals
  set user_id = p_user_id,
      verification_status = case
        when verification_status = 'verified' and not verified_by_founder then 'pending'::public.verification_status
        else verification_status
      end,
      verified_at = case
        when verification_status = 'verified' and not verified_by_founder then null
        else verified_at
      end,
      -- From now on the Pro app's own review decides.
      verified_by_founder = false
  where id = (
    select id from public.professionals
    where user_id is null and public.normalize_phone(phone) = public.normalize_phone(p_phone)
    limit 1
  );
end;
$$;
revoke execute on function public.link_professional_account(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Desk saves record who checked the worker
-- ---------------------------------------------------------------------------
-- Same rules as before (see 20261206000000_desk_security_fixes.sql), plus:
--   * a founder saving a Desk worker as checked marks it as a founder check;
--   * a staff member changing the status or the phone number of a Desk worker
--     removes the founder mark (so a staff member cannot keep a founder's
--     check while swapping in a different person's phone number).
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
  founder boolean := public.is_admin();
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
    insert into public.professionals (full_name, phone, area, verification_status, is_available, verified_by_founder)
    values (v_name, v_phone, v_area, v_status, v_available, founder and v_status = 'verified')
    returning * into worker;
  else
    select * into worker from public.professionals where id = worker_id for update;
    if not found then
      raise exception 'That worker was not found.' using errcode = 'P0001';
    end if;
    if worker.user_id is not null and not founder
       and (v_name is distinct from worker.full_name or v_phone is distinct from worker.phone) then
      raise exception 'Only the founders can change the name or number of a worker who uses the Pro app.' using errcode = 'P0001';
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
