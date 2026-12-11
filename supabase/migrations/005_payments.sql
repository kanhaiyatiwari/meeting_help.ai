-- Step 5: one-time Razorpay purchases (12-hour pack = 720 minutes).
-- Only server code (Edge Functions with the service-role key) writes here.

create table if not exists public.purchases (
  id                  bigint generated always as identity primary key,
  user_id             uuid not null references auth.users (id) on delete cascade,
  razorpay_order_id   text not null unique,
  razorpay_payment_id text unique,
  amount_paise        integer not null,
  currency            text not null default 'INR',
  minutes             integer not null,
  status              text not null default 'created' check (status in ('created', 'paid')),
  created_at          timestamptz not null default now(),
  paid_at             timestamptz
);
create index if not exists purchases_user_idx on public.purchases (user_id, created_at desc);

alter table public.purchases enable row level security;
drop policy if exists "own purchases read" on public.purchases;
create policy "own purchases read" on public.purchases for select using (auth.uid() = user_id);
revoke insert, update, delete on public.purchases from authenticated, anon;

-- Credits a paid order exactly once (safe to call from both the browser
-- verify step and the webhook). Minutes left now + the pack's minutes become
-- the new quota, counted from now. Returns true only on the call that credited.
create or replace function public.credit_purchase(p_order_id text, p_payment_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  pur      public.purchases;
  sub      public.subscriptions;
  used     numeric;
  left_min numeric := 0;
begin
  select * into pur from public.purchases where razorpay_order_id = p_order_id for update;
  if not found or pur.status = 'paid' then
    return false;
  end if;

  select * into sub from public.subscriptions where user_id = pur.user_id for update;
  if not found then
    insert into public.subscriptions (user_id, plan, status, minutes_quota)
    values (pur.user_id, 'trial', 'active', 0)
    returning * into sub;
  end if;

  if sub.status = 'active' and (sub.current_period_end is null or sub.current_period_end > now()) then
    select coalesce(sum(u.minutes), 0) into used
    from public.usage_sessions u
    where u.user_id = pur.user_id
      and (sub.plan = 'trial' or u.started_at >= sub.current_period_start);
    left_min := greatest(0, sub.minutes_quota - used);
  end if;

  update public.subscriptions
     set plan = 'pro',
         status = 'active',
         minutes_quota = round(left_min)::integer + pur.minutes,
         current_period_start = now(),
         current_period_end = null,
         updated_at = now()
   where user_id = pur.user_id;

  update public.purchases
     set status = 'paid', razorpay_payment_id = p_payment_id, paid_at = now()
   where id = pur.id;

  return true;
end;
$$;

revoke all on function public.credit_purchase(text, text) from public, anon, authenticated;
grant execute on function public.credit_purchase(text, text) to service_role;
