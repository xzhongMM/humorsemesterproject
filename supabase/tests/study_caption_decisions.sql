-- Run as an administrator. Fixtures roll back.
begin;
set local statement_timeout = '15s';
do $$
declare participant uuid; other_participant uuid; mapping_id bigint;
begin
  select id into participant from public.profiles
  where not is_superadmin order by id limit 1;
  select id into other_participant from public.profiles
  where not is_superadmin and id <> participant order by id limit 1;
  if participant is null or other_participant is null then
    raise exception 'Verification requires two participant profiles';
  end if;
  perform set_config('test.participant', participant::text, true);
  perform set_config('test.other_participant', other_participant::text, true);
  perform set_config('request.jwt.claim.sub', participant::text, true);
end;
$$;

insert into public.studies (id, is_private, start_datetime_utc, end_datetime_utc)
overriding system value values (-91004, true, null, null);

insert into public.study_caption_mappings (study_id, caption_id)
select -91004, id
from public.captions
order by id
limit 1;

select set_config(
  'test.mapping_id',
  (select id::text from public.study_caption_mappings where study_id = -91004),
  true
);

set local role authenticated;
do $$
declare affected integer;
begin
  insert into public.study_caption_decisions (
    profile_id, study_caption_mapping_id, decision
  ) values (
    current_setting('test.participant')::uuid,
    current_setting('test.mapping_id')::bigint,
    'liked'
  );
  update public.study_caption_decisions
  set decision = 'passed'
  where profile_id = current_setting('test.participant')::uuid
    and study_caption_mapping_id = current_setting('test.mapping_id')::bigint;
  if not exists (
    select 1 from public.study_caption_decisions
    where profile_id = current_setting('test.participant')::uuid
      and study_caption_mapping_id = current_setting('test.mapping_id')::bigint
      and decision = 'passed'
  ) then
    raise exception 'Participant could not update their own decision';
  end if;
  begin
    insert into public.study_caption_decisions (
      profile_id, study_caption_mapping_id, decision
    ) values (
      current_setting('test.other_participant')::uuid,
      current_setting('test.mapping_id')::bigint,
      'liked'
    );
    raise exception 'Cross-user decision insert unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.study_caption_decisions (
      profile_id, study_caption_mapping_id, decision
    ) values (
      current_setting('test.participant')::uuid,
      current_setting('test.mapping_id')::bigint,
      'unknown'
    );
    raise exception 'Invalid decision unexpectedly succeeded';
  exception when check_violation then null;
  end;
  perform set_config('request.jwt.claim.sub', current_setting('test.other_participant'), true);
  if exists (
    select 1 from public.study_caption_decisions
    where study_caption_mapping_id = current_setting('test.mapping_id')::bigint
  ) then
    raise exception 'Another participant could read this decision';
  end if;
  update public.study_caption_decisions set decision = 'skipped';
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'Cross-user decision update succeeded'; end if;
end;
$$;

reset role;
set local role anon;
do $$
begin
  begin
    perform 1 from public.study_caption_decisions;
    raise exception 'Anonymous decision read unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
end;
$$;

rollback;
select 'PASS: caption decision validation and participant isolation' as result;
