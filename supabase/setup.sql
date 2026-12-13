-- Lumen — complete database setup.
--
-- Paste this whole file into the Supabase SQL editor and press Run. It is every
-- migration in supabase/migrations/ concatenated in order, with idempotency
-- guards added, so running it twice is safe.

-- ==========================================================
-- 0001_init.sql
-- ==========================================================

-- Lumen — initial schema.
-- Row-Level Security is enabled on every user-owned table in this same migration,
-- never retrofitted (spec Section 14).

create extension if not exists "pgcrypto";
create extension if not exists "vector";

-- ---------------------------------------------------------------- users ----

create table if not exists public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text,
  avatar_url text,
  onboarding_business_type text,
  default_model text,
  voice_storage_enabled boolean not null default false,
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

-- Mirror auth.users on signup so app code only ever reads public.users.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.users (id, email, full_name, avatar_url)
  values (
    new.id,
    new.email,
    new.raw_user_meta_data ->> 'full_name',
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ------------------------------------------------------------- projects ----

do $$ begin
  create type public.project_status as enum ('draft', 'generating', 'ready', 'failed');
exception when duplicate_object then null;
end $$;
do $$ begin
  create type public.generation_input_mode as enum ('prompt', 'screenshot', 'voice', 'template');
exception when duplicate_object then null;
end $$;
do $$ begin
  create type public.version_source as enum ('initial', 'chat', 'visual_edit', 'screenshot', 'voice', 'template');
exception when duplicate_object then null;
end $$;

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  name text not null,
  slug text not null,
  business_type text,
  description text,
  status public.project_status not null default 'draft',
  model text,
  design_system jsonb,
  current_version_id uuid,
  is_template boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists projects_user_id_idx on public.projects (user_id, created_at desc);

create table if not exists public.project_versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  version_number integer not null,
  label text,
  source public.version_source not null default 'initial',
  files jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create unique index if not exists project_versions_number_idx on public.project_versions (project_id, version_number);

do $$ begin
  alter table public.projects add constraint projects_current_version_fk foreign key (current_version_id) references public.project_versions (id) on delete set null;
exception when duplicate_object then null;
end $$;

create table if not exists public.generation_jobs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  status text not null default 'queued',
  stage text,
  input_mode public.generation_input_mode not null default 'prompt',
  prompt_text text,
  screenshot_url text,
  model_used text,
  tokens_in integer not null default 0,
  tokens_out integer not null default 0,
  cost_usd numeric(12, 6) not null default 0,
  error text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists generation_jobs_project_idx on public.generation_jobs (project_id, created_at desc);

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'system')),
  content text not null,
  version_id uuid references public.project_versions (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_project_idx on public.chat_messages (project_id, created_at);

-- ------------------------------------------------------------- chatbots ----

create table if not exists public.chatbots (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  name text not null default 'Assistant',
  greeting text not null default 'Hi! Ask me anything about us.',
  tone text not null default 'friendly' check (tone in ('friendly', 'professional', 'concise')),
  accent_color text not null default '#111111',
  embed_key text not null unique default encode(gen_random_bytes(16), 'hex'),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists chatbots_project_idx on public.chatbots (project_id);

create table if not exists public.chatbot_documents (
  id uuid primary key default gen_random_uuid(),
  chatbot_id uuid not null references public.chatbots (id) on delete cascade,
  source_type text not null check (source_type in ('site', 'faq', 'connector')),
  title text,
  content text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.chatbot_embeddings (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.chatbot_documents (id) on delete cascade,
  chatbot_id uuid not null references public.chatbots (id) on delete cascade,
  chunk_text text not null,
  embedding vector(1536),
  created_at timestamptz not null default now()
);
create index if not exists chatbot_embeddings_chatbot_idx on public.chatbot_embeddings (chatbot_id);

create table if not exists public.chatbot_conversations (
  id uuid primary key default gen_random_uuid(),
  chatbot_id uuid not null references public.chatbots (id) on delete cascade,
  visitor_session_id text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.chatbot_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.chatbot_conversations (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  created_at timestamptz not null default now()
);

-- Cosine-similarity retrieval for the chatbot RAG loop.
create or replace function public.match_chatbot_chunks(
  p_chatbot_id uuid,
  p_embedding vector(1536),
  p_limit integer default 6
)
returns table (chunk_text text, similarity float)
language sql
stable
as $$
  select e.chunk_text, 1 - (e.embedding <=> p_embedding) as similarity
  from public.chatbot_embeddings e
  where e.chatbot_id = p_chatbot_id and e.embedding is not null
  order by e.embedding <=> p_embedding
  limit p_limit;
$$;

-- ------------------------------------------- credentials, usage, billing ----

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  provider text not null default 'openai',
  encrypted_key text not null,
  last4 text not null,
  is_active boolean not null default true,
  validated_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists api_keys_user_provider_idx on public.api_keys (user_id, provider) where is_active;

create table if not exists public.connectors_account (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  provider text not null,
  encrypted_credentials text,
  metadata jsonb not null default '{}'::jsonb,
  status text not null default 'connected',
  connected_at timestamptz not null default now()
);
create unique index if not exists connectors_account_idx on public.connectors_account (user_id, provider);

create table if not exists public.connectors_project (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  provider text not null,
  config jsonb not null default '{}'::jsonb,
  status text not null default 'enabled',
  created_at timestamptz not null default now()
);
create unique index if not exists connectors_project_idx on public.connectors_project (project_id, provider);

create table if not exists public.usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  event_type text not null,
  model text,
  key_source text not null default 'platform' check (key_source in ('platform', 'byok')),
  tokens_in integer not null default 0,
  tokens_out integer not null default 0,
  cost_usd numeric(12, 6) not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists usage_events_user_idx on public.usage_events (user_id, created_at desc);

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  razorpay_subscription_id text unique,
  razorpay_customer_id text,
  plan text not null default 'free',
  status text not null default 'created',
  gstin text,
  current_period_end timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists subscriptions_user_idx on public.subscriptions (user_id);

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references public.subscriptions (id) on delete cascade,
  razorpay_invoice_id text unique,
  razorpay_payment_id text,
  amount_paise integer not null,
  currency text not null default 'INR',
  gstin text,
  pdf_url text,
  status text not null default 'paid',
  issued_at timestamptz not null default now()
);

create table if not exists public.templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  category text not null,
  description text,
  project_id uuid references public.projects (id) on delete set null,
  preview_url text,
  sort_order integer not null default 0,
  is_published boolean not null default true
);

-- Sliding-window rate limiting, Postgres-backed so there is no Redis dependency.
create table if not exists public.rate_limit_events (
  id bigserial primary key,
  bucket text not null,
  created_at timestamptz not null default now()
);
create index if not exists rate_limit_events_bucket_idx on public.rate_limit_events (bucket, created_at desc);

create table if not exists public.flagged_content (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects (id) on delete cascade,
  reason text not null,
  detail text,
  resolved boolean not null default false,
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------------ RLS ----

alter table public.users enable row level security;
alter table public.projects enable row level security;
alter table public.project_versions enable row level security;
alter table public.generation_jobs enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chatbots enable row level security;
alter table public.chatbot_documents enable row level security;
alter table public.chatbot_embeddings enable row level security;
alter table public.chatbot_conversations enable row level security;
alter table public.chatbot_messages enable row level security;
alter table public.api_keys enable row level security;
alter table public.connectors_account enable row level security;
alter table public.connectors_project enable row level security;
alter table public.usage_events enable row level security;
alter table public.subscriptions enable row level security;
alter table public.invoices enable row level security;
alter table public.templates enable row level security;
alter table public.rate_limit_events enable row level security;
alter table public.flagged_content enable row level security;

drop policy if exists "users read self" on public.users;
create policy "users read self"
  on public.users
  for select using (auth.uid() = id);
drop policy if exists "users update self" on public.users;
create policy "users update self"
  on public.users
  for update using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "projects owner all" on public.projects;
create policy "projects owner all"
  on public.projects
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "projects public templates readable" on public.projects;
create policy "projects public templates readable"
  on public.projects
  for select using (is_template);

drop policy if exists "versions via project" on public.project_versions;
create policy "versions via project"
  on public.project_versions
  for all using (
    exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid())
  ) with check (
    exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid())
  );

drop policy if exists "jobs owner all" on public.generation_jobs;
create policy "jobs owner all"
  on public.generation_jobs
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "chat via project" on public.chat_messages;
create policy "chat via project"
  on public.chat_messages
  for all using (
    exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid())
  ) with check (
    exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid())
  );

drop policy if exists "chatbots via project" on public.chatbots;
create policy "chatbots via project"
  on public.chatbots
  for all using (
    exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid())
  ) with check (
    exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid())
  );

drop policy if exists "chatbot docs via chatbot" on public.chatbot_documents;
create policy "chatbot docs via chatbot"
  on public.chatbot_documents
  for all using (
    exists (
      select 1 from public.chatbots c
      join public.projects p on p.id = c.project_id
      where c.id = chatbot_id and p.user_id = auth.uid()
    )
  ) with check (
    exists (
      select 1 from public.chatbots c
      join public.projects p on p.id = c.project_id
      where c.id = chatbot_id and p.user_id = auth.uid()
    )
  );

drop policy if exists "chatbot embeddings via chatbot" on public.chatbot_embeddings;
create policy "chatbot embeddings via chatbot"
  on public.chatbot_embeddings
  for all using (
    exists (
      select 1 from public.chatbots c
      join public.projects p on p.id = c.project_id
      where c.id = chatbot_id and p.user_id = auth.uid()
    )
  ) with check (
    exists (
      select 1 from public.chatbots c
      join public.projects p on p.id = c.project_id
      where c.id = chatbot_id and p.user_id = auth.uid()
    )
  );

drop policy if exists "chatbot conversations via chatbot" on public.chatbot_conversations;
create policy "chatbot conversations via chatbot"
  on public.chatbot_conversations
  for select using (
    exists (
      select 1 from public.chatbots c
      join public.projects p on p.id = c.project_id
      where c.id = chatbot_id and p.user_id = auth.uid()
    )
  );

drop policy if exists "chatbot messages via conversation" on public.chatbot_messages;
create policy "chatbot messages via conversation"
  on public.chatbot_messages
  for select using (
    exists (
      select 1 from public.chatbot_conversations cv
      join public.chatbots c on c.id = cv.chatbot_id
      join public.projects p on p.id = c.project_id
      where cv.id = conversation_id and p.user_id = auth.uid()
    )
  );

drop policy if exists "api keys owner all" on public.api_keys;
create policy "api keys owner all"
  on public.api_keys
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "account connectors owner all" on public.connectors_account;
create policy "account connectors owner all"
  on public.connectors_account
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "project connectors via project" on public.connectors_project;
create policy "project connectors via project"
  on public.connectors_project
  for all using (
    exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid())
  ) with check (
    exists (select 1 from public.projects p where p.id = project_id and p.user_id = auth.uid())
  );

drop policy if exists "usage owner read" on public.usage_events;
create policy "usage owner read"
  on public.usage_events
  for select using (auth.uid() = user_id);

drop policy if exists "subscription owner read" on public.subscriptions;
create policy "subscription owner read"
  on public.subscriptions
  for select using (auth.uid() = user_id);

drop policy if exists "invoices via subscription" on public.invoices;
create policy "invoices via subscription"
  on public.invoices
  for select using (
    exists (select 1 from public.subscriptions s where s.id = subscription_id and s.user_id = auth.uid())
  );

drop policy if exists "templates public read" on public.templates;
create policy "templates public read"
  on public.templates
  for select using (is_published);

-- rate_limit_events and flagged_content are written only by the service role,
-- which bypasses RLS; no policy is granted to end users on purpose.

-- ==========================================================
-- 0002_storage.sql
-- ==========================================================

-- Storage for the blob-shaped things: uploaded reference screenshots and any
-- images a user swaps into a generated site. Generated *code* lives in
-- project_versions.files so a version is written as a single transactional row.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'project-assets',
  'project-assets',
  true,
  8388608,
  array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml']
)
on conflict (id) do nothing;

-- Objects are namespaced by project id; owners write, everyone reads (generated
-- sites are public by nature and reference these URLs directly).
drop policy if exists "project assets are publicly readable" on storage.objects;
create policy "project assets are publicly readable"
  on storage.objects for select
  using (bucket_id = 'project-assets');

drop policy if exists "owners upload project assets" on storage.objects;
create policy "owners upload project assets"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'project-assets'
    and exists (
      select 1 from public.projects p
      where p.user_id = auth.uid()
        and p.id::text = split_part(name, '/', 1)
    )
  );

drop policy if exists "owners delete project assets" on storage.objects;
create policy "owners delete project assets"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'project-assets'
    and exists (
      select 1 from public.projects p
      where p.user_id = auth.uid()
        and p.id::text = split_part(name, '/', 1)
    )
  );

-- ==========================================================
-- 0003_admin_and_trial.sql
-- ==========================================================

-- Grants the founding admin and shortens the free trial to one day.
--
-- Safe to re-run: every statement is idempotent.

-- ------------------------------------------------------------ admin ----

-- The account that owns this deployment. LUMEN_ADMIN_EMAILS does the same job
-- at runtime for a fresh signup; this covers a row that already exists.
update public.users
set is_admin = true
where lower(email) = 'socialsprouts1@gmail.com';

-- Admins read the whole user table from the admin panel. The panel itself
-- goes through the service role, but this keeps the policy honest for anything
-- that queries as the signed-in user.
drop policy if exists "admins read all users" on public.users;
create policy "admins read all users"
  on public.users
  for select using (
    exists (select 1 from public.users me where me.id = auth.uid() and me.is_admin)
  );

-- ------------------------------------------------------------ trial ----

-- New signups get one day; see TRIAL_DAYS in src/lib/razorpay.ts.
-- Existing trials are clamped to one day from when they started, so the policy
-- applies to everyone rather than only to accounts created from now on.
update public.subscriptions
set current_period_end = created_at + interval '1 day'
where status = 'trialing'
  and current_period_end > created_at + interval '1 day';

-- ==========================================================
-- 0004_freemium.sql
-- ==========================================================

-- Freemium: the free tier is permanent rather than a trial that expires.
--
-- Accounts previously on a countdown move to 'free' with no end date. Paid
-- subscriptions are untouched — only the ceiling differs between the two, and
-- neither one gates access to the product.

update public.subscriptions
set status = 'free',
    current_period_end = null,
    updated_at = now()
where status in ('trialing', 'expired')
  and razorpay_subscription_id is null;

-- ==========================================================
-- 0005_backfill_profiles.sql
-- ==========================================================

-- Backfill profile rows for accounts that registered before the trigger existed.
--
-- handle_new_user mirrors auth.users into public.users on insert, so it only
-- covers signups after it was installed. Six tables carry a foreign key to
-- public.users, which means an account without a profile row cannot create
-- anything at all. Safe to re-run.

insert into public.users (id, email, full_name, avatar_url, created_at)
select
  au.id,
  coalesce(au.email, ''),
  au.raw_user_meta_data ->> 'full_name',
  au.raw_user_meta_data ->> 'avatar_url',
  coalesce(au.created_at, now())
from auth.users au
left join public.users pu on pu.id = au.id
where pu.id is null;

-- Anyone listed as a bootstrap admin keeps that flag after the backfill.
update public.users
set is_admin = true
where lower(email) = 'socialsprouts1@gmail.com';

-- ==========================================================
-- 0006_deploy_targets.sql
-- ==========================================================

-- Remember where a project was deployed, so a domain can be attached to it
-- later without asking the user to find the Vercel project by hand.

alter table public.projects add column if not exists vercel_project_id text;
alter table public.projects add column if not exists vercel_project_name text;
alter table public.projects add column if not exists deploy_url text;
alter table public.projects add column if not exists custom_domain text;

-- ==========================================================
-- 0007_job_progress.sql
-- ==========================================================

-- Generation runs on the server now, detached from whatever tab started it, so
-- progress has to live somewhere a returning browser can read it.

alter table public.generation_jobs
  add column if not exists progress jsonb not null default '{}'::jsonb;

create index if not exists generation_jobs_status_idx
  on public.generation_jobs (status)
  where status in ('queued', 'running');

-- ==========================================================
-- 0008_publish.sql
-- ==========================================================

alter table public.projects add column if not exists published_at timestamptz;
alter table public.projects add column if not exists public_slug text;
alter table public.projects add column if not exists favicon_url text;

create unique index if not exists projects_public_slug_key
  on public.projects (public_slug)
  where public_slug is not null;

drop policy if exists "published projects are public" on public.projects;
create policy "published projects are public"
  on public.projects for select
  using (published_at is not null);

-- ==========================================================
-- 0009_payment_link.sql
-- ==========================================================

alter table public.projects add column if not exists payment_url text;
alter table public.projects add column if not exists payment_label text;

-- ==========================================================
-- 0010_chatbot_errors.sql
-- ==========================================================

alter table public.chatbots add column if not exists last_error text;
alter table public.chatbots add column if not exists last_error_at timestamptz;

-- ---------------------------------------------------------------------------
-- 0011_attachment_media.sql
-- ---------------------------------------------------------------------------

-- Attachments in the chat composer: images and video.
--
-- The bucket was created for images at 8MB, and `on conflict do nothing` means
-- an existing project never picked up a change to those columns. Both are set
-- explicitly here so re-running this file fixes a bucket that already exists,
-- which is the whole point of setup.sql being re-runnable.
--
-- 50MB matches Supabase's default project-wide upload ceiling; a bucket cannot
-- usefully be raised above it without also raising that.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'project-assets',
  'project-assets',
  true,
  52428800,
  array[
    'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/svg+xml',
    'image/x-icon', 'image/vnd.microsoft.icon',
    'video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'
  ]
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- 0012_leads.sql
-- ---------------------------------------------------------------------------

-- Enquiries from a published site.
--
-- Until now the form on every generated site called form.reset() and wrote
-- "Thank you — we will be in touch shortly." into the page. Nothing was sent
-- anywhere. A customer typed their phone number, believed they had made
-- contact, and the owner never heard. This is where those go instead.

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  -- Everything the visitor typed. All optional: a form that refuses a lead
  -- because a field was blank loses the lead.
  name text,
  contact text,
  message text,
  -- Which page it came from, so "half my enquiries are from the pricing page"
  -- is answerable.
  page text,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create index if not exists leads_project_created_idx
  on public.leads (project_id, created_at desc);

alter table public.leads enable row level security;

-- Only the owner of the project can see or touch its leads. Inserts do not
-- happen through this policy at all: the public endpoint writes with the
-- service role, because the visitor filling in the form is not signed in and
-- must never get a key that can read anything back.
drop policy if exists "owners read their leads" on public.leads;
create policy "owners read their leads"
  on public.leads for select
  to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = leads.project_id and p.user_id = auth.uid()
    )
  );

drop policy if exists "owners update their leads" on public.leads;
create policy "owners update their leads"
  on public.leads for update
  to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = leads.project_id and p.user_id = auth.uid()
    )
  );

drop policy if exists "owners delete their leads" on public.leads;
create policy "owners delete their leads"
  on public.leads for delete
  to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = leads.project_id and p.user_id = auth.uid()
    )
  );

-- ---------------------------------------------------------------------------
-- 0013_traffic_whatsapp_bookings.sql
-- ---------------------------------------------------------------------------

-- Three things a small business needs from its website, none of which existed:
-- knowing whether anyone visited, being reachable on WhatsApp, and taking a
-- booking.

-- ---------------------------------------------------------------- traffic --
--
-- Counted server-side, rolled up by day. No cookie, no third-party script, no
-- per-visit row to grow forever — just "how many people, which pages, which
-- day", which is the whole question an owner actually has.

create table if not exists public.site_visits (
  project_id uuid not null references public.projects(id) on delete cascade,
  day date not null,
  path text not null,
  views integer not null default 0,
  primary key (project_id, day, path)
);

-- One row per person per day, identified by a one-way hash that cannot be
-- turned back into an address. Deliberately not a visitor profile: there is
-- nothing here to join across days, sites, or anything else.
create table if not exists public.site_visitors (
  project_id uuid not null references public.projects(id) on delete cascade,
  day date not null,
  visitor_hash text not null,
  primary key (project_id, day, visitor_hash)
);

alter table public.site_visits enable row level security;
alter table public.site_visitors enable row level security;

drop policy if exists "owners read their traffic" on public.site_visits;
create policy "owners read their traffic"
  on public.site_visits for select to authenticated
  using (exists (select 1 from public.projects p
                 where p.id = site_visits.project_id and p.user_id = auth.uid()));

drop policy if exists "owners read their visitors" on public.site_visitors;
create policy "owners read their visitors"
  on public.site_visitors for select to authenticated
  using (exists (select 1 from public.projects p
                 where p.id = site_visitors.project_id and p.user_id = auth.uid()));

-- Counting is an increment, which an upsert cannot express, so it is one
-- function called once per page view rather than a read followed by a write.
create or replace function public.record_visit(p_project uuid, p_path text, p_visitor text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.site_visits (project_id, day, path, views)
  values (p_project, current_date, p_path, 1)
  on conflict (project_id, day, path)
  do update set views = public.site_visits.views + 1;

  insert into public.site_visitors (project_id, day, visitor_hash)
  values (p_project, current_date, p_visitor)
  on conflict do nothing;
end;
$$;

-- ------------------------------------------------- whatsapp and bookings --

alter table public.projects add column if not exists whatsapp_number text;
alter table public.projects add column if not exists whatsapp_message text;
-- When on, the enquiry form hands the message to WhatsApp instead of only
-- filing it. No API and no approval needed: the customer sends it themselves,
-- which is how a shop in Akola already works.
alter table public.projects add column if not exists whatsapp_leads boolean not null default false;

alter table public.projects add column if not exists booking_enabled boolean not null default false;
alter table public.projects add column if not exists booking_services text[] not null default '{}';
alter table public.projects add column if not exists booking_note text;

-- A booking is an enquiry with a date on it, not a separate inbox: the owner
-- looks in one place, and a booking that arrives without a chosen slot is
-- still a lead rather than a dropped row.
alter table public.leads add column if not exists kind text not null default 'enquiry';
alter table public.leads add column if not exists service text;
-- Kept as the date and time the customer picked, not a timestamp: converting
-- "Tuesday 10am" into an instant needs a timezone nobody asked them for, and
-- getting it wrong means turning up on the wrong day.
alter table public.leads add column if not exists preferred_date date;
alter table public.leads add column if not exists preferred_time text;

-- ---------------------------------------------------------------------------
-- 0014_error_events.sql
-- ---------------------------------------------------------------------------

-- Somewhere for a failure to be visible.
--
-- A build once ran for two hours writing the same page over and over, and
-- nothing anywhere said so: the catch blocks that kept the site serving also
-- kept the reason to themselves. This is the other half of that trade — keep
-- serving, but write down what went wrong.

create table if not exists public.error_events (
  id uuid primary key default gen_random_uuid(),
  -- Both nullable: plenty of failures happen before there is a signed-in user
  -- or a project to blame, and those are exactly the ones worth seeing.
  user_id uuid references public.users(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  -- Where it happened, as a short dotted name: 'generation.step', 'lead.insert'.
  scope text not null,
  message text not null,
  -- Anything that helps, and nothing that identifies anyone: no request bodies,
  -- no keys, no addresses.
  detail jsonb,
  created_at timestamptz not null default now()
);

create index if not exists error_events_created_idx on public.error_events (created_at desc);
create index if not exists error_events_scope_idx on public.error_events (scope, created_at desc);

alter table public.error_events enable row level security;

-- Written by the service role only, and read by admins. A normal user has no
-- business reading other people's failures, and no need to write their own.
drop policy if exists "admins read errors" on public.error_events;
create policy "admins read errors"
  on public.error_events for select to authenticated
  using (exists (select 1 from public.users u where u.id = auth.uid() and u.is_admin));

-- ---------------------------------------------------------------------------
-- 0015_shop.sql
-- ---------------------------------------------------------------------------

-- A real shop: products, a cart's worth of order, and what it costs to send.
--
-- This is the part that was missing every time someone asked for an
-- e-commerce site and got a gallery with prices printed under the pictures.
-- A picture of a product is not a product: it has a price that changes, a
-- stock count that runs out, a category it belongs to, and an order that has
-- to reach the owner with an address attached.
--
-- Money is stored in paise, as integers. Never floats: 0.1 + 0.2 is not 0.3,
-- and a rupee that is out by a hundredth is a rupee somebody argues about.

-- ---------------------------------------------------------------- products --

create table if not exists public.shop_products (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  -- What the product's page is addressed by. Unique within a shop, because
  -- that is the whole of its URL.
  slug text not null,
  title text not null,
  -- The paragraph on the product page.
  description text,
  -- A one-line version for the card in the grid.
  summary text,
  price_paise integer not null default 0 check (price_paise >= 0),
  -- The crossed-out price, when there is one. Null means not on offer.
  compare_at_paise integer check (compare_at_paise is null or compare_at_paise >= 0),
  category text,
  -- Hosted URLs, in the order they should be shown. The first is the card.
  images jsonb not null default '[]'::jsonb,
  -- Null means "not counted" — plenty of small shops do not count stock, and
  -- forcing them to would take the shop down every time they forgot.
  stock integer check (stock is null or stock >= 0),
  active boolean not null default true,
  -- Where it sits in the grid. Lower first.
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, slug)
);

create index if not exists shop_products_project_idx
  on public.shop_products (project_id, position, created_at);

create index if not exists shop_products_category_idx
  on public.shop_products (project_id, category);

-- ---------------------------------------------------------------- shipping --

create table if not exists public.shop_shipping_rates (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  label text not null,
  -- "2–4 working days", "Same day within Akola" — the bit customers decide on.
  note text,
  price_paise integer not null default 0 check (price_paise >= 0),
  -- Free over this much, when set. Null means it is never free.
  free_over_paise integer check (free_over_paise is null or free_over_paise >= 0),
  position integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists shop_shipping_project_idx
  on public.shop_shipping_rates (project_id, position);

-- ------------------------------------------------------------------ orders --

create table if not exists public.shop_orders (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  -- What the customer is told to quote. Short, readable over a phone.
  reference text not null,
  customer_name text,
  customer_contact text,
  customer_email text,
  address text,
  city text,
  postcode text,
  note text,
  shipping_label text,
  -- Every total is recorded as charged, not recomputed later: a price that
  -- changes next week must not change what somebody already agreed to pay.
  subtotal_paise integer not null default 0,
  shipping_paise integer not null default 0,
  total_paise integer not null default 0,
  -- placed | paid | packed | sent | cancelled
  status text not null default 'placed',
  -- cod | link — how it is being paid for, as far as the site knows.
  payment_method text not null default 'cod',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, reference)
);

create index if not exists shop_orders_project_created_idx
  on public.shop_orders (project_id, created_at desc);

create table if not exists public.shop_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.shop_orders(id) on delete cascade,
  -- Kept if the product is later deleted: the order still has to make sense.
  product_id uuid references public.shop_products(id) on delete set null,
  title text not null,
  unit_paise integer not null default 0,
  quantity integer not null default 1 check (quantity > 0),
  line_paise integer not null default 0
);

create index if not exists shop_order_items_order_idx
  on public.shop_order_items (order_id);

-- ---------------------------------------------------------- shop settings --

alter table public.projects add column if not exists shop_enabled boolean not null default false;
-- Pay on delivery. On by default because for most shops this is the only way
-- money actually changes hands, and a checkout with no way to finish is worse
-- than no checkout.
alter table public.projects add column if not exists shop_cod_enabled boolean not null default true;
-- What is said under the Pay button when a payment link is configured.
alter table public.projects add column if not exists shop_payment_note text;

-- --------------------------------------------------------------------- RLS --
--
-- Owners read and write their own; customers never hold a key at all. The
-- public shop page and the checkout endpoint both go through the service role,
-- exactly as enquiries do, so a visitor's browser can never read a stock
-- count, another shop's orders, or anyone's address.

alter table public.shop_products enable row level security;
alter table public.shop_shipping_rates enable row level security;
alter table public.shop_orders enable row level security;
alter table public.shop_order_items enable row level security;

drop policy if exists "owners manage their products" on public.shop_products;
create policy "owners manage their products"
  on public.shop_products for all
  to authenticated
  using (
    exists (select 1 from public.projects p where p.id = shop_products.project_id and p.user_id = auth.uid())
  )
  with check (
    exists (select 1 from public.projects p where p.id = shop_products.project_id and p.user_id = auth.uid())
  );

drop policy if exists "owners manage their shipping" on public.shop_shipping_rates;
create policy "owners manage their shipping"
  on public.shop_shipping_rates for all
  to authenticated
  using (
    exists (select 1 from public.projects p where p.id = shop_shipping_rates.project_id and p.user_id = auth.uid())
  )
  with check (
    exists (select 1 from public.projects p where p.id = shop_shipping_rates.project_id and p.user_id = auth.uid())
  );

drop policy if exists "owners read their orders" on public.shop_orders;
create policy "owners read their orders"
  on public.shop_orders for select
  to authenticated
  using (
    exists (select 1 from public.projects p where p.id = shop_orders.project_id and p.user_id = auth.uid())
  );

drop policy if exists "owners update their orders" on public.shop_orders;
create policy "owners update their orders"
  on public.shop_orders for update
  to authenticated
  using (
    exists (select 1 from public.projects p where p.id = shop_orders.project_id and p.user_id = auth.uid())
  );

drop policy if exists "owners read their order items" on public.shop_order_items;
create policy "owners read their order items"
  on public.shop_order_items for select
  to authenticated
  using (
    exists (
      select 1 from public.shop_orders o
      join public.projects p on p.id = o.project_id
      where o.id = shop_order_items.order_id and p.user_id = auth.uid()
    )
  );

-- ---------------------------------------------------------------------------
-- 0016_projects_not_public.sql
-- ---------------------------------------------------------------------------

-- Stop every signed-in person seeing every published site.
--
-- Migration 0008 added this, to make a published site readable by the public:
--
--   create policy "published projects are public"
--     on public.projects for select
--     using (published_at is not null);
--
-- It was never needed. Every path that serves a site to a stranger — the
-- published site itself, the enquiry endpoint, the shop's checkout — reads with
-- the service role, because the visitor has no session and must never hold a
-- key that can read anything back. So the policy granted nothing to the public
-- that the public did not already have, and granted a great deal to everybody
-- else: row-level security applies to signed-in users too, so it let every
-- Lumen account select every published project in the system.
--
-- What that looked like from the outside: two people, two accounts, and the
-- same sites listed under "My sites" on both — because the sites they had in
-- common were the published ones. The unpublished ones stayed private, which
-- is why it read as a puzzle rather than as a leak.
--
-- Worse than the listing: a good deal of the app proves ownership by selecting
-- the project through row-level security and treating a hit as proof, then
-- writing with the service role. With this policy in place that proof was
-- false for any published project, so one account could edit another's site.
-- The select side is fixed here; the call sites are fixed in the same commit,
-- so neither is the only thing standing between two accounts.

drop policy if exists "published projects are public" on public.projects;

-- Templates stay readable, which is the one case that genuinely is public and
-- has its own flag rather than being inferred from a timestamp.

-- ---------------------------------------------------------------------------
-- 0017_project_blueprint.sql
-- ---------------------------------------------------------------------------

-- The template a project was built from.
--
-- Sites used to be generated from a prompt alone: the model decided what a
-- dental clinic's home page should contain, and the answer was different every
-- time and rarely complete. A blueprint fixes the structure before the model is
-- asked anything, so this records which one, and every later step — a rebuilt
-- section, a new page, a redesign — works from the same architecture rather
-- than improvising a second one.
--
-- Nullable on purpose: every project that exists today was built without one,
-- and they keep working exactly as they did.

alter table public.projects add column if not exists blueprint_id text;
alter table public.generation_jobs add column if not exists blueprint_id text;

comment on column public.projects.blueprint_id is
  'Template this site was built from, from src/lib/templates. Null for sites generated before templates existed.';

-- ---------------------------------------------------------------------------
-- 0018_shop_payments.sql
-- ---------------------------------------------------------------------------

-- Paying for an order, rather than only placing one.
--
-- A shop could take an order and tell the customer to pay on delivery, or send
-- them to a payment link the owner pasted in by hand. Neither records that
-- money actually arrived, so the owner had no way to tell a paid order from an
-- unpaid one except by remembering.
--
-- These columns hold what Razorpay gives back, and nothing the browser said:
-- the order id is created server-side from the total this table already holds,
-- and paid_at is only written after the signature has been checked against the
-- owner's own key secret.

alter table public.shop_orders add column if not exists payment_provider text;
alter table public.shop_orders add column if not exists payment_order_id text;
alter table public.shop_orders add column if not exists payment_id text;
alter table public.shop_orders add column if not exists paid_at timestamptz;

-- Looked up by the payment order id when the customer comes back from the
-- gateway, so it has to be quick and it has to be unique per shop.
create unique index if not exists shop_orders_payment_order_id_idx
  on public.shop_orders (payment_order_id)
  where payment_order_id is not null;

comment on column public.shop_orders.payment_order_id is
  'The gateway''s own order id. Created server-side from total_paise — never from an amount the browser sent.';
comment on column public.shop_orders.paid_at is
  'Set only after the gateway signature has been verified with the owner''s key secret.';

-- ---------------------------------------------------------------------------
-- 0019_project_trash.sql
-- ---------------------------------------------------------------------------

-- A deleted project, recoverable.
--
-- Deleting was permanent and immediate: one click, one confirm, and every
-- version, every page and every order attached to it was gone. That is a
-- destructive default for the only copy of somebody's website.
--
-- The column is nullable and every existing project has it null, so nothing
-- changes for anything already there.

alter table public.projects add column if not exists deleted_at timestamptz;

-- The listing and the trash both filter on it, per owner.
create index if not exists projects_user_deleted_idx
  on public.projects (user_id, deleted_at);

comment on column public.projects.deleted_at is
  'In the trash since. A trashed project is hidden from the list and stops serving its published site, but nothing is destroyed until it is emptied.';

-- Plans, plural.
--
-- subscriptions.plan existed with a default of 'lumen_monthly_inr', from when
-- there was one plan and the column was decoration. It now decides the tier an
-- account is on and the credits it gets every day, so it holds a key from the
-- plan catalogue in src/lib/plans.ts: free, pro_monthly, pro_yearly,
-- premium_monthly, premium_yearly.
--
-- The old default is remapped rather than left alone: a row carrying it was
-- created free, by ensureSubscriptionRow, and reading it as a paid plan would
-- hand somebody a tier nobody paid for.

alter table public.subscriptions alter column plan set default 'free';

update public.subscriptions
   set plan = case
     when status in ('active', 'authenticated', 'charged') then 'pro_monthly'
     else 'free'
   end
 where plan is null or plan = 'lumen_monthly_inr';

create index if not exists subscriptions_plan_idx on public.subscriptions (plan);

-- Credits given by hand.
--
-- The free tier is derived rather than stored: what is left is FREE_CREDITS
-- minus everything the account has ever spent on the shared key. That is the
-- right shape — there is no balance to keep in step and a refund is a deleted
-- row — but it leaves no way to give somebody more. A friend testing the
-- product, a beta user, an apology for a build that failed: all of them need
-- credits that did not come from signing up.
--
-- So a grant is a row, and the balance adds them up. It keeps the property that
-- made the derived version worth having: nothing can drift, every credit has a
-- reason and a date against it, and taking one back is deleting the row that
-- gave it.

create table if not exists public.credit_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  -- Positive to give, negative to take back. Both are history.
  credits integer not null,
  -- Why. Shown in the admin panel and nowhere else.
  reason text,
  granted_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists credit_grants_user_idx
  on public.credit_grants (user_id, created_at desc);

alter table public.credit_grants enable row level security;

-- Written by the service role only. An account may see what it was given —
-- the meter counts it — but nobody may write themselves a balance.
drop policy if exists "owner reads own grants" on public.credit_grants;
create policy "owner reads own grants"
  on public.credit_grants for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "admins read grants" on public.credit_grants;
create policy "admins read grants"
  on public.credit_grants for select to authenticated
  using (exists (select 1 from public.users u where u.id = auth.uid() and u.is_admin));

-- Bring somebody in, both of you get credits.
--
-- The reward itself is a credit_grants row, which is why this table holds no
-- balance of its own: the grant is the record of what was given, and this is
-- the record of why. One row per account referred, enforced by a unique index
-- rather than by remembering to check — an account can be referred once, by one
-- person, ever, and the database is the only place that can promise it.

alter table public.users add column if not exists referral_code text;

create unique index if not exists users_referral_code_idx
  on public.users (referral_code)
  where referral_code is not null;

create table if not exists public.referrals (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references public.users (id) on delete cascade,
  -- The account that signed up. Unique: referred once, by one person, ever.
  referred_id uuid not null references public.users (id) on delete cascade,
  -- The code as it was typed, kept even if the referrer later changes theirs.
  code text not null,
  created_at timestamptz not null default now(),
  constraint referrals_not_self check (referrer_id <> referred_id)
);

create unique index if not exists referrals_referred_idx on public.referrals (referred_id);
create index if not exists referrals_referrer_idx on public.referrals (referrer_id, created_at desc);

alter table public.referrals enable row level security;

-- Read-only, like credit_grants, and for the same reason: the rows pay out in
-- credits, so the service role is the only thing that may write one.
drop policy if exists "owner reads own referrals" on public.referrals;
create policy "owner reads own referrals"
  on public.referrals for select to authenticated
  using (referrer_id = auth.uid() or referred_id = auth.uid());

drop policy if exists "admins read referrals" on public.referrals;
create policy "admins read referrals"
  on public.referrals for select to authenticated
  using (exists (select 1 from public.users u where u.id = auth.uid() and u.is_admin));

-- Briefs written for a feature that does not exist yet.
--
-- 3D Studio is on the Premium plan as a promise. The showcase says so, and it
-- still ends in an input box — because the most useful thing a page about an
-- unbuilt feature can do is collect what people actually want from it. These
-- rows are that: real briefs, in the words of the people who would pay, from
-- before a line of it was written.
--
-- user_id is nullable on purpose. The marketing page is public, and somebody
-- who is not signed in describing exactly what they want is the most valuable
-- row in the table.

create table if not exists public.studio_interest (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.users (id) on delete set null,
  email text,
  brief text not null,
  /** Which of the eight kinds they picked, when they picked one. */
  category text,
  created_at timestamptz not null default now()
);

create index if not exists studio_interest_created_idx
  on public.studio_interest (created_at desc);

alter table public.studio_interest enable row level security;

-- Written through the service role, read by admins. Nobody else has any
-- business reading what other people are planning to launch.
drop policy if exists "admins read studio interest" on public.studio_interest;
create policy "admins read studio interest"
  on public.studio_interest for select to authenticated
  using (exists (select 1 from public.users u where u.id = auth.uid() and u.is_admin));
-- Switches, global and per account.
--
-- Two tables rather than one, because they answer two different questions and
-- the per-account one has to be able to say "on" as loudly as it says "off".
-- A single table keyed on a nullable user_id would make "off for everyone,
-- on for this one person" a pair of rows whose precedence lived in whichever
-- query happened to read them.
--
-- Precedence is decided in src/lib/features.ts and nowhere else: a row for the
-- user wins, then the global switch, then the default written in the code.
-- Absent rows are the normal case — nothing is written until somebody flips
-- something — so every query has to treat "no row" as "use the default".

create table if not exists public.feature_flags (
  key text primary key,
  enabled boolean not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

create table if not exists public.user_features (
  user_id uuid not null references auth.users (id) on delete cascade,
  key text not null,
  enabled boolean not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  primary key (user_id, key)
);

create index if not exists user_features_user_idx on public.user_features (user_id);

alter table public.feature_flags enable row level security;
alter table public.user_features enable row level security;

-- Read-only to the account it is about, so the app can hide what it must hide
-- without going through the service role on every page render. Written only by
-- the service role, which is what the admin actions use: a user who could write
-- their own row could switch on anything that was switched off.
drop policy if exists "owner reads own feature overrides" on public.user_features;
create policy "owner reads own feature overrides"
  on public.user_features for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "admins read feature overrides" on public.user_features;
create policy "admins read feature overrides"
  on public.user_features for select to authenticated
  using (exists (select 1 from public.users u where u.id = auth.uid() and u.is_admin));

-- The global switches are not a secret: every signed-in account needs to know
-- whether a feature is open in order to render the sidebar correctly.
drop policy if exists "everyone reads feature flags" on public.feature_flags;
create policy "everyone reads feature flags"
  on public.feature_flags for select to authenticated
  using (true);

-- The direction a site was built in.
--
-- Stored so the next build for this account can be steered away from it. It
-- is the whole of the "don't give me the same website twice" mechanism, and
-- it lives on the project rather than in a log of its own: the direction is a
-- fact about the site that was made, so a second table could only ever drift
-- out of step with what is actually on the page.
--
-- Nullable, and read defensively. Every project built before this column
-- existed has no direction, which the chooser reads as "nothing to avoid".

alter table public.projects add column if not exists direction jsonb;

create index if not exists projects_direction_idx
  on public.projects (user_id, created_at desc)
  where direction is not null;

-- The chatbot grows up.
--
-- Four things, and the first one is a bug fix rather than a feature: a
-- freshly built site had a chat bubble on it whose only honest answer was
-- "I don't have any site content indexed yet", because indexing only ever ran
-- from the owner pressing Save. `indexed_at` is what lets a build say whether
-- it has done that yet.

alter table public.chatbots add column if not exists avatar_url text;
alter table public.chatbots add column if not exists avatar_preset text;
alter table public.chatbots add column if not exists theme text not null default 'clean';
alter table public.chatbots add column if not exists faq text;
alter table public.chatbots add column if not exists indexed_at timestamptz;
alter table public.chatbots add column if not exists chunk_count integer not null default 0;

-- Answering a visitor costs money, so it is metered like everything else.
--
-- Separate from build credits on purpose: a site owner who has spent their
-- build credits still wants the assistant on their live site answering
-- customers, and a visitor's question is not the owner's generation. Counted
-- per month per chatbot, reset by comparing the period rather than by a job.
alter table public.chatbots add column if not exists replies_used integer not null default 0;
alter table public.chatbots add column if not exists replies_period text;

-- The owner's own LLM key for the assistant, encrypted, so a busy site can
-- carry on past the free allowance without Lumen paying for it.
alter table public.chatbots add column if not exists own_key_cipher text;
alter table public.chatbots add column if not exists own_key_hint text;

create index if not exists chatbots_project_idx on public.chatbots (project_id);

-- The voice agent.
--
-- Off by default and the owner's own key only, deliberately. A spoken
-- conversation is open-ended — there is no "ten replies" to count when
-- somebody can talk for four minutes — so metering it fairly would mean
-- billing by the second, which is a product decision nobody has made. Text
-- keeps the free allowance; voice is something a site turns on with its own
-- key.

alter table public.chatbots add column if not exists voice_enabled boolean not null default false;
alter table public.chatbots add column if not exists voice_id text not null default 'alloy';

-- Customers' own domains, held on Lumen's own deployment.
--
-- Connecting a domain used to require the owner to connect a Vercel account
-- and deploy the site there first, which is three technical steps before the
-- one they asked for. The domain now attaches to Lumen's own project, and a
-- request arriving on it is routed to the published site by its hostname —
-- so this table is read on the path of every request that is not Lumen's own
-- host, and the index on hostname is load-bearing rather than tidiness.
--
-- One row per hostname that answers. A root domain gets two: the apex and its
-- www, because a certificate for one is a certificate error on the other.

create table if not exists public.custom_domains (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- Lower-cased and without a port or scheme; normaliseHostname decides.
  hostname text not null,
  -- The name the owner actually typed. Both rows of a pair share it, so
  -- removing the domain removes the www with it.
  root text not null,
  -- Vercel has issued a certificate and DNS resolves here.
  verified boolean not null default false,
  verified_at timestamptz,
  -- The last thing Vercel said, so the panel can explain a wait.
  last_error text,
  created_at timestamptz not null default now()
);

create unique index if not exists custom_domains_hostname_key on public.custom_domains (hostname);
create index if not exists custom_domains_project_idx on public.custom_domains (project_id);
create index if not exists custom_domains_user_idx on public.custom_domains (user_id);

alter table public.custom_domains enable row level security;

drop policy if exists "own domains" on public.custom_domains;
create policy "own domains" on public.custom_domains
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- The published site is served to strangers, so the hostname lookup runs with
-- the service role rather than as the visitor. No anon policy is added: a
-- visitor has no business reading the table at all.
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
