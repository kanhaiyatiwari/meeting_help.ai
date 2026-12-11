-- Table access for purchases (newer Supabase projects don't auto-grant).
-- Users can read their own purchases (RLS limits rows); only server code writes.
grant select on public.purchases to authenticated;
grant all on public.purchases to service_role;
grant usage, select on all sequences in schema public to service_role;
