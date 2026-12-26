-- Each approved Supabase Auth account consumes one of three slots.
-- Manage membership only from a trusted database administrator session.
create table public.mobile_feed_members (
  slot smallint primary key check (slot between 1 and 3),
  user_id uuid not null unique references auth.users(id) on delete cascade
);

alter table public.mobile_feed_members enable row level security;
revoke all on table public.mobile_feed_members from public, anon, authenticated, service_role;
grant select on table public.mobile_feed_members to service_role;
