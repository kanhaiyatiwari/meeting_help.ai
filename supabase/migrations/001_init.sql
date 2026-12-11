-- Interview Copilot — Step 1 schema: profiles, subscriptions, usage.
-- Run this once in Supabase: Dashboard → SQL Editor → New query → paste → Run.
--
-- Security model:
--   * The desktop app only ever uses the PUBLIC anon key + the user's login.
--   * Row Level Security (RLS) lets a user READ only their own rows.
--   * Nobody can WRITE plans or usage from the app. Those are written only by
--     server code (Edge Functions / payment webhook) using the service-role key.

-- ---------- profiles ----------
create table if not exists public.profiles (
  id                uuid primary key references auth.users (id) on delete cascade,
  email             text,
  full_name         text,
  active_session_id text,            -- used later for "one device at a time"
  created_at        timestamptz not null default now()
);

-- ---------- subscriptions (one row per user) ----------
create table if not exists public.subscriptions (
  user_id                  uuid primary key references auth.users (id) on delete cascade,
  plan                     text not null default 'trial' check (plan in ('trial', 'pro')),
  status                   text not null default 'active' check (status in ('active', 'expired', 'cancelled')),
  minutes_quota            integer not null default 20,   -- trial = 20 min total; pro = 1200 min (20 h) / month
  current_period_start     timestamptz not null default now(),
  current_period_end       timestamptz,                    -- null for trial (no expiry, just the quota)
  razorpay_customer_id     text,
  razorpay_subscription_id text,
  updated_at               timestamptz not null default now()
);

-- ---------- usage (one row per listening session) ----------
create table if not exists public.usage_sessions (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  started_at timestamptz not null default now(),
  ended_at   timestamptz,
  minutes    numeric(8, 2) not null default 0
);
create index if not exists usage_sessions_user_started_idx on public.usage_sessions (user_id, started_at desc);

-- ---------- Row Level Security ----------
alter table public.profiles       enable row level security;
alter table public.subscriptions  enable row level security;
alter table public.usage_sessions enable row level security;

drop policy if exists "own profile read"   on public.profiles;
drop policy if exists "own profile update" on public.profiles;
drop policy if exists "own sub read"       on public.subscriptions;
drop policy if exists "own usage read"     on public.usage_sessions;

create policy "own profile read"   on public.profiles       for select using (auth.uid() = id);
create policy "own profile update" on public.profiles       for update using (auth.uid() = id) with check (auth.uid() = id);
create policy "own sub read"       on public.subscriptions  for select using (auth.uid() = user_id);
create policy "own usage read"     on public.usage_sessions for select using (auth.uid() = user_id);

-- Users may only change their display name — not email or session id.
revoke update on public.profiles from authenticated, anon;
grant  update (full_name) on public.profiles to authenticated;
-- No insert/update/delete on subscriptions or usage from the app at all.
revoke insert, update, delete on public.subscriptions  from authenticated, anon;
revoke insert, update, delete on public.usage_sessions from authenticated, anon;

-- ---------- New sign-up → profile + free trial ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email) values (new.id, new.email)
  on conflict (id) do nothing;
  insert into public.subscriptions (user_id, plan, status, minutes_quota)
  values (new.id, 'trial', 'active', 20)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Helper: minutes used in the current period ----------
-- Trial counts all-time usage; Pro counts usage since current_period_start.
create or replace function public.my_minutes_used()
returns numeric
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(sum(u.minutes), 0)
  from public.usage_sessions u
  join public.subscriptions s on s.user_id = u.user_id
  where u.user_id = auth.uid()
    and (s.plan = 'trial' or u.started_at >= s.current_period_start);
$$;
grant execute on function public.my_minutes_used() to authenticated;
