-- Tradevi Premium — subscriptions table
-- Run this once in your Supabase project's SQL Editor (Project → SQL Editor → New query).
-- See SUBSCRIPTIONS.md for the full walkthrough.

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade unique,
  paypal_subscription_id text unique,
  status text not null default 'NONE', -- mirrors PayPal: APPROVAL_PENDING | APPROVED | ACTIVE | SUSPENDED | CANCELLED | EXPIRED | NONE
  plan_id text,
  updated_at timestamptz not null default now()
);

create index if not exists subscriptions_paypal_subscription_id_idx
  on public.subscriptions (paypal_subscription_id);

alter table public.subscriptions enable row level security;

-- Users can read only their own subscription row.
create policy "Users can view own subscription"
  on public.subscriptions for select
  using (auth.uid() = user_id);

-- Users can create/attach their own subscription row when they complete
-- PayPal checkout (see app/api/subscription/link). Later status changes
-- (cancellation, expiry) come from the PayPal webhook, which uses the
-- service-role key and bypasses RLS entirely — it does not need a policy.
create policy "Users can insert own subscription"
  on public.subscriptions for insert
  with check (auth.uid() = user_id);

create policy "Users can update own subscription"
  on public.subscriptions for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Journal — one row per trade, scoped to the signed-in account.
create table if not exists public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  ticker text not null,
  contract text not null default '',
  entry_price numeric not null,
  exit_price numeric,
  setup text not null default '',
  trigger_reason text not null default '',
  emotion text not null default 'calm',
  followed_rules boolean not null default true,
  profit_loss numeric,
  profit_loss_pct numeric,
  lesson_learned text,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  status text not null default 'open' check (status in ('open', 'closed')),
  alert_id text
);

create index if not exists journal_entries_user_id_created_at_idx
  on public.journal_entries (user_id, created_at desc);

alter table public.journal_entries enable row level security;

drop policy if exists "Users can view own journal" on public.journal_entries;
drop policy if exists "Users can insert own journal" on public.journal_entries;
drop policy if exists "Users can update own journal" on public.journal_entries;
drop policy if exists "Users can delete own journal" on public.journal_entries;

create policy "Users can view own journal"
  on public.journal_entries for select
  using (auth.uid() = user_id);

create policy "Users can insert own journal"
  on public.journal_entries for insert
  with check (auth.uid() = user_id);

create policy "Users can update own journal"
  on public.journal_entries for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Users can delete own journal"
  on public.journal_entries for delete
  using (auth.uid() = user_id);

-- TradingView alert webhooks — not user-scoped, this is the account owner's
-- own TradingView alerts pushed in from the chart, readable by anyone signed
-- into the app. Only the webhook route (service-role key) writes to it.
create table if not exists public.tv_alerts (
  id uuid primary key default gen_random_uuid(),
  symbol text not null,
  message text not null default '',
  payload jsonb,
  received_at timestamptz not null default now()
);

create index if not exists tv_alerts_received_at_idx
  on public.tv_alerts (received_at desc);

alter table public.tv_alerts enable row level security;

drop policy if exists "Signed-in users can view TradingView alerts" on public.tv_alerts;

create policy "Signed-in users can view TradingView alerts"
  on public.tv_alerts for select
  using (auth.role() = 'authenticated');

-- No insert/update/delete policy — the webhook route uses the service-role
-- key, which bypasses RLS entirely, same as the PayPal webhook.

-- Crash Intelligence — daily end-of-day put-chain snapshots recorded from
-- Tradier by /api/crash/snapshot (Vercel Cron). This is Tradevi's own
-- historical options record, built from the day recording starts. Only the
-- server (service-role key) reads or writes it.
create table if not exists public.crash_option_snapshots (
  id bigserial primary key,
  trade_date date not null,
  captured_at timestamptz not null,
  underlying text not null,
  underlying_price numeric,
  option_symbol text not null,
  option_type text not null check (option_type in ('put', 'call')),
  expiration date not null,
  strike numeric not null,
  bid numeric,
  ask numeric,
  last numeric,
  volume integer,
  open_interest integer,
  delta numeric,
  gamma numeric,
  theta numeric,
  vega numeric,
  iv numeric,
  greeks_updated_at timestamptz,
  source text not null default 'Tradier',
  unique (trade_date, option_symbol)
);

create index if not exists crash_option_snapshots_lookup_idx
  on public.crash_option_snapshots (underlying, trade_date);

alter table public.crash_option_snapshots enable row level security;
-- No policies: only the service-role key (server) can read or write.

-- Pre-Market Trade Callouts — daily record written by /api/premarket/record
-- (Vercel Cron). Hypothetical paper callouts from the default settings; no
-- account data. Only the server (service-role key) reads or writes it.
create table if not exists public.premarket_callouts (
  id bigserial primary key,
  day date not null,
  callout_id text not null unique,
  symbol text not null,
  engine text not null check (engine in ('scalp', 'hold')),
  side text not null check (side in ('long', 'short')),
  status text not null,
  result jsonb,
  callout jsonb not null,
  recorded_at timestamptz not null default now()
);
create index if not exists premarket_callouts_day_idx on public.premarket_callouts (day);
alter table public.premarket_callouts enable row level security;
