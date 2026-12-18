-- Manual operations for the Sauraha field test.
--
-- Hotels, restaurants and homes call or WhatsApp the team; the team writes the
-- job down here, picks a worker, follows it to the end and records the money.
-- Clients and workers may have no app account at all:
--   * clients live in ops_clients (not tied to a sign-in);
--   * workers are ordinary rows in public.professionals with user_id null.
--     They are never sent app offers (auto_offer_job needs a user_id), and if
--     they later sign in to the Pro app with the same phone, the existing
--     link_professional_account() joins the two automatically.
--
-- Only the team (profiles.role = 'admin') can see or change anything here.

-- ---------------------------------------------------------------------------
-- Clients
-- ---------------------------------------------------------------------------
create table public.ops_clients (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 120),
  kind text not null default 'hotel'
    check (kind in ('hotel', 'restaurant', 'home', 'shop', 'office', 'other')),
  contact_name text check (length(contact_name) <= 120),
  -- Mobiles are stored as +97798XXXXXXXX; landlines (e.g. 056-580123) as typed.
  phone text check (phone is null or phone ~ '^\+?[0-9][0-9 -]{5,19}$'),
  area text check (length(area) <= 80),
  address text check (length(address) <= 300),
  notes text check (length(notes) <= 2000),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Jobs
-- ---------------------------------------------------------------------------
create type public.ops_job_status as enum ('new', 'assigned', 'in_progress', 'done', 'cancelled');
create type public.ops_payment_status as enum ('unpaid', 'part_paid', 'paid', 'waived');

create table public.ops_jobs (
  id uuid primary key default gen_random_uuid(),
  -- A short number to say on the phone: "job 14".
  job_number integer generated always as identity unique,
  client_id uuid not null references public.ops_clients (id) on delete restrict,
  service_id uuid references public.services (id) on delete set null,   -- the trade
  problem text not null check (length(trim(problem)) between 3 and 2000),
  location text check (length(location) <= 300),                       -- "room 204", "kitchen"
  urgency text not null default 'normal' check (urgency in ('normal', 'today', 'emergency')),
  scheduled_for timestamptz,
  status public.ops_job_status not null default 'new',
  professional_id uuid references public.professionals (id) on delete set null,

  -- Money, in rupees. The split is recorded per job until the test shows
  -- which model works (commission, fixed fee or margin).
  quoted_price numeric(10, 2) check (quoted_price >= 0),
  final_price numeric(10, 2) check (final_price >= 0),
  worker_share numeric(10, 2) check (worker_share >= 0),
  our_share numeric(10, 2) generated always as (final_price - worker_share) stored,
  payment_status public.ops_payment_status not null default 'unpaid',
  amount_received numeric(10, 2) not null default 0 check (amount_received >= 0),
  paid_via text check (paid_via in ('cash', 'esewa', 'khalti', 'bank', 'other')),
  collected_by text check (collected_by in ('worker', 'team')),

  rating smallint check (rating between 1 and 5),                      -- the client's verdict
  cancel_reason text check (length(cancel_reason) <= 500),
  assigned_at timestamptz,
  started_at timestamptz,
  done_at timestamptz,
  cancelled_at timestamptz,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (worker_share is null or final_price is null or worker_share <= final_price)
);

create index ops_jobs_status_idx on public.ops_jobs (status, scheduled_for);
create index ops_jobs_client_idx on public.ops_jobs (client_id, created_at desc);
create index ops_jobs_worker_idx on public.ops_jobs (professional_id, created_at desc);

-- Everything that happened to a job, in order, with who did it: the shared
-- memory for a team working from different places.
create table public.ops_job_events (
  id bigint generated always as identity primary key,
  job_id uuid not null references public.ops_jobs (id) on delete cascade,
  kind text not null check (kind in ('created', 'status', 'worker', 'payment', 'note')),
  note text not null check (length(trim(note)) between 1 and 2000),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index ops_job_events_job_idx on public.ops_job_events (job_id, created_at);

-- ---------------------------------------------------------------------------
-- Rules kept by the database, whatever the page sends
-- ---------------------------------------------------------------------------
create or replace function public.ops_clean_client()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.name := trim(new.name);
  new.phone := nullif(trim(coalesce(new.phone, '')), '');
  new.phone := coalesce(public.normalize_mobile(new.phone), new.phone);
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  return new;
end;
$$;

create trigger ops_clients_clean before insert or update on public.ops_clients
  for each row execute function public.ops_clean_client();

create or replace function public.ops_check_job()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'assigned' and new.professional_id is null then
    new.status := 'new';   -- worker removed before the work started
  end if;
  if new.status in ('in_progress', 'done') and new.professional_id is null then
    raise exception 'Pick a worker for this job first.' using errcode = 'P0001';
  end if;
  if new.status = 'new' and new.professional_id is not null then
    new.status := 'assigned';
  end if;
  if new.status = 'cancelled' and coalesce(trim(new.cancel_reason), '') = '' then
    raise exception 'Please write why the job was cancelled.' using errcode = 'P0001';
  end if;

  if tg_op = 'INSERT' or new.professional_id is distinct from old.professional_id then
    new.assigned_at := case when new.professional_id is null then null else now() end;
  end if;
  if new.status = 'in_progress' and (tg_op = 'INSERT' or old.status <> 'in_progress') then
    new.started_at := coalesce(new.started_at, now());
  end if;
  if new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then
    new.done_at := now();
  elsif new.status <> 'done' then
    new.done_at := null;
  end if;
  if new.status = 'cancelled' and (tg_op = 'INSERT' or old.status <> 'cancelled') then
    new.cancelled_at := now();
  elsif new.status <> 'cancelled' then
    new.cancelled_at := null;
  end if;

  -- Payment status follows the money actually received.
  if new.payment_status <> 'waived' then
    new.payment_status := case
      when new.amount_received <= 0 then 'unpaid'
      when new.final_price is not null and new.amount_received >= new.final_price then 'paid'
      else 'part_paid'
    end;
  end if;
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  return new;
end;
$$;

create trigger ops_jobs_check before insert or update on public.ops_jobs
  for each row execute function public.ops_check_job();

-- Writes the history automatically, so it can't be forgotten or faked.
create or replace function public.ops_log_job()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  worker_name text;
begin
  if tg_op = 'INSERT' then
    insert into public.ops_job_events (job_id, kind, note) values (new.id, 'created', 'Job recorded');
    if new.professional_id is not null then
      select full_name into worker_name from public.professionals where id = new.professional_id;
      insert into public.ops_job_events (job_id, kind, note)
        values (new.id, 'worker', 'Worker: ' || coalesce(worker_name, 'unknown'));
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
  if new.amount_received is distinct from old.amount_received
     or new.payment_status is distinct from old.payment_status then
    insert into public.ops_job_events (job_id, kind, note) values (new.id, 'payment',
      case when new.payment_status = 'waived' then 'Payment waived'
           else 'Received Rs ' || trim(to_char(new.amount_received, 'FM999999990.##'))
                || coalesce(' by ' || new.paid_via, '') end);
  end if;
  return new;
end;
$$;

create trigger ops_jobs_log after insert or update on public.ops_jobs
  for each row execute function public.ops_log_job();

revoke execute on function public.ops_clean_client() from public, anon, authenticated;
revoke execute on function public.ops_check_job() from public, anon, authenticated;
revoke execute on function public.ops_log_job() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Access: the team only
-- ---------------------------------------------------------------------------
alter table public.ops_clients enable row level security;
alter table public.ops_jobs enable row level security;
alter table public.ops_job_events enable row level security;

revoke all on public.ops_clients, public.ops_jobs, public.ops_job_events from anon;

create policy "team manages ops_clients" on public.ops_clients
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "team manages ops_jobs" on public.ops_jobs
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
-- History can be read and added to (notes), never edited or removed.
create policy "team reads ops_job_events" on public.ops_job_events
  for select to authenticated using ((select public.is_admin()));
create policy "team adds notes" on public.ops_job_events
  for insert to authenticated with check ((select public.is_admin()) and kind = 'note');
revoke update, delete on public.ops_job_events from authenticated;
