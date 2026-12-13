-- Asking for more credits.
--
-- A paid plan now stops at the spend its subscription pays for, and the two
-- ways past it are a bigger plan or more credits on this one. The second had
-- no door: credits could only be added from the admin panel, which meant the
-- owner had to already know to ask, and know whom.
--
-- A request, not a purchase. There is no one-off payment flow in Lumen yet, so
-- this records that somebody wants credits and puts it where the founder will
-- see it. Pretending it was a checkout would be a button that charges nobody.

create table if not exists public.credit_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- What they asked for. Capped in the route, not here, so the limit can move
  -- without a migration.
  credits integer not null check (credits > 0),
  -- Why, in their words. Optional: most people will just press the button.
  note text,
  status text not null default 'pending' check (status in ('pending', 'granted', 'declined')),
  -- Set when an admin acts on it, so a request cannot be counted twice.
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists credit_requests_pending_idx
  on public.credit_requests (created_at desc)
  where status = 'pending';
create index if not exists credit_requests_user_idx on public.credit_requests (user_id, created_at desc);

alter table public.credit_requests enable row level security;

-- An account may ask, and may see what it has asked for. It may not change a
-- request after the fact, and it may not resolve one: granting credits is the
-- service role's job, through grantCredits(), which checks for an admin first.
drop policy if exists "own credit requests" on public.credit_requests;
create policy "own credit requests" on public.credit_requests
  for select using (auth.uid() = user_id);

drop policy if exists "ask for credits" on public.credit_requests;
create policy "ask for credits" on public.credit_requests
  for insert with check (auth.uid() = user_id and status = 'pending');
