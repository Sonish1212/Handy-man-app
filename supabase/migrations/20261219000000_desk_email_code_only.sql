-- Handyman Desk: sign in with the email code alone (founder decision, 19 Dec 2026)
--
-- 20261206030000 (audit HMA-04) let the Desk open only after a second step,
-- a code from an authenticator app ("aal2"). The founders decided that step
-- was too hard for the rest of the team, so the Desk now opens with the
-- email sign-in code alone.
--
-- Accepted risk: anyone who gets into a team member's email can open the
-- Desk. Team rule instead: every Desk email account has its own 2-Step
-- Verification switched on (for Gmail: Google 2-Step Verification).
--
-- Everything else stays: only accounts with the admin or staff role get in,
-- staff limits still apply, and every change is still logged.

create or replace function public.is_desk_team()
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  return exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and role::text in ('admin', 'staff')
  );
end;
$$;
revoke execute on function public.is_desk_team() from public, anon;
grant execute on function public.is_desk_team() to authenticated;
