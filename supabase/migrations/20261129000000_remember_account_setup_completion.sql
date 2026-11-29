-- Existing accounts have already passed the initial account setup flow.
-- New profiles receive false and are prompted once after their first login.
alter table public.profiles
  add column account_setup_completed boolean not null default true;

alter table public.profiles
  alter column account_setup_completed set default false;

comment on column public.profiles.account_setup_completed is
  'Whether the account has completed its one-time first-login setup prompts. This does not imply notification consent.';
