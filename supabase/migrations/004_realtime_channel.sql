-- Live phone <-> desktop link over Supabase Realtime (no Wi-Fi pairing needed).
--
-- Each user gets ONE private channel named  'talkbini:<their user id>'.
-- Both the desktop app and the phone web app (talkbini.com/app) log in with the
-- same account and join it. These policies make sure a logged-in user can only
-- send to / listen on / show presence in THEIR OWN channel.
--
-- Applies to Broadcast (commands + live answers) and Presence (desktop online).

-- (Row Level Security is already ON for realtime.messages; Supabase owns that table.)

drop policy if exists "talkbini: read own channel" on realtime.messages;
create policy "talkbini: read own channel"
  on realtime.messages for select
  to authenticated
  using ( (select realtime.topic()) = 'talkbini:' || (select auth.uid())::text );

drop policy if exists "talkbini: write own channel" on realtime.messages;
create policy "talkbini: write own channel"
  on realtime.messages for insert
  to authenticated
  with check ( (select realtime.topic()) = 'talkbini:' || (select auth.uid())::text );
