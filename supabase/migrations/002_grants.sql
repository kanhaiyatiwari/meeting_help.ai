-- Newer Supabase projects do not auto-grant table access to the API roles.
-- Logged-in users ("authenticated") need SELECT so RLS can show them THEIR OWN rows.
-- Row Level Security (001_init.sql) still limits every query to the user's own data.
-- "anon" (logged-out) gets nothing.
grant usage on schema public to authenticated;
grant select on public.profiles       to authenticated;
grant select on public.subscriptions  to authenticated;
grant select on public.usage_sessions to authenticated;
grant update (full_name) on public.profiles to authenticated;
grant execute on function public.my_minutes_used() to authenticated;

-- Server code (Edge Functions with the service-role key) needs full access.
grant usage on schema public to service_role;
grant all on public.profiles, public.subscriptions, public.usage_sessions to service_role;
grant usage, select on all sequences in schema public to service_role;
