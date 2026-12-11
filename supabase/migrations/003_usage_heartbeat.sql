-- Step 3: minute tracking. The server counts listening time from heartbeats
-- (the app pings every ~30 s while listening). Time is measured with the
-- SERVER clock, so the app cannot inflate or shrink it.
alter table public.usage_sessions
  add column if not exists last_beat_at timestamptz not null default now();

-- Fast lookup of a user's open (not yet ended) session.
create index if not exists usage_sessions_open_idx
  on public.usage_sessions (user_id)
  where ended_at is null;
