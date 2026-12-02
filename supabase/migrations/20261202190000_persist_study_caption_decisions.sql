create table public.study_caption_decisions (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  study_caption_mapping_id bigint not null
    references public.study_caption_mappings(id) on delete cascade,
  decision text not null check (decision in ('liked', 'passed', 'skipped')),
  updated_at timestamptz not null default statement_timestamp(),
  primary key (profile_id, study_caption_mapping_id)
);

create function public.stamp_study_caption_decision_updated_at()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  new.updated_at := statement_timestamp();
  return new;
end;
$$;

create trigger study_caption_decisions_updated_at
  before update on public.study_caption_decisions
  for each row execute function public.stamp_study_caption_decision_updated_at();

alter table public.study_caption_decisions enable row level security;
revoke all on public.study_caption_decisions from public, anon, authenticated;
grant select, insert, update, delete on public.study_caption_decisions to authenticated;

create policy "Participants can read their own caption decisions"
  on public.study_caption_decisions for select to authenticated
  using (profile_id = (select auth.uid()));

create policy "Participants can insert their own caption decisions"
  on public.study_caption_decisions for insert to authenticated
  with check (profile_id = (select auth.uid()));

create policy "Participants can update their own caption decisions"
  on public.study_caption_decisions for update to authenticated
  using (profile_id = (select auth.uid()))
  with check (profile_id = (select auth.uid()));

create policy "Participants can delete their own caption decisions"
  on public.study_caption_decisions for delete to authenticated
  using (profile_id = (select auth.uid()));
