-- Run in the Supabase SQL Editor for the intended project/database.
-- Exact, case-insensitive matches:
--   - profiles.first_name + profiles.last_name = "Molly Zhong"
--   - auth metadata full_name/name = "Molly Zhong"
--
-- First run the read-only preview query below and inspect every matching row.
-- Then run the DO block to delete the accounts and directly owned data.
-- The DO block is a single statement and does not rely on temporary tables
-- persisting between SQL Editor requests.

-- Read-only preview.
select
  u.id,
  u.email,
  p.first_name,
  p.last_name,
  u.raw_user_meta_data ->> 'full_name' as metadata_full_name,
  u.raw_user_meta_data ->> 'name' as metadata_name
from auth.users u
left join public.profiles p on p.id = u.id
where lower(trim(concat_ws(' ', p.first_name, p.last_name))) = 'molly zhong'
   or lower(trim(coalesce(u.raw_user_meta_data ->> 'full_name', ''))) = 'molly zhong'
   or lower(trim(coalesce(u.raw_user_meta_data ->> 'name', ''))) = 'molly zhong'
order by u.email;

-- Destructive: run only after reviewing the preview above.
do $$
declare
  profile_ids uuid[];
  user_ids uuid[];
  replacement_profile_id uuid;
  replacement_user_id uuid;
  fk record;
  has_references boolean;
  affected_count bigint;
begin
  select coalesce(array_agg(distinct p.id), '{}'::uuid[])
  into profile_ids
  from public.profiles p
  where lower(trim(concat_ws(' ', p.first_name, p.last_name))) = 'molly zhong'
     or exists (
       select 1
       from auth.users u
       where u.id = p.id
         and (
           lower(trim(coalesce(u.raw_user_meta_data ->> 'full_name', ''))) = 'molly zhong'
           or lower(trim(coalesce(u.raw_user_meta_data ->> 'name', ''))) = 'molly zhong'
         )
     );

  select coalesce(array_agg(distinct u.id), '{}'::uuid[])
  into user_ids
  from auth.users u
  left join public.profiles p on p.id = u.id
  where lower(trim(concat_ws(' ', p.first_name, p.last_name))) = 'molly zhong'
     or lower(trim(coalesce(u.raw_user_meta_data ->> 'full_name', ''))) = 'molly zhong'
     or lower(trim(coalesce(u.raw_user_meta_data ->> 'name', ''))) = 'molly zhong';

  if cardinality(profile_ids) = 0 and cardinality(user_ids) = 0 then
    raise notice 'No Molly Zhong profiles or Auth users matched; nothing was deleted.';
    return;
  end if;

  select p.id
  into replacement_profile_id
  from public.profiles p
  where not (p.id = any(profile_ids))
  order by p.is_superadmin desc, p.id
  limit 1;

  select u.id
  into replacement_user_id
  from auth.users u
  where not (u.id = any(user_ids))
  order by u.id
  limit 1;

  -- Preserve shared/reference rows by reassigning only their audit attribution.
  for fk in
    select
      child_ns.nspname as child_schema,
      child_table.relname as child_table,
      child_col.attname as child_column,
      parent_ns.nspname as parent_schema,
      parent_table.relname as parent_table
    from pg_constraint c
    join pg_class child_table on child_table.oid = c.conrelid
    join pg_namespace child_ns on child_ns.oid = child_table.relnamespace
    join pg_class parent_table on parent_table.oid = c.confrelid
    join pg_namespace parent_ns on parent_ns.oid = parent_table.relnamespace
    join pg_attribute child_col
      on child_col.attrelid = c.conrelid
     and child_col.attnum = c.conkey[1]
    where c.contype = 'f'
      and cardinality(c.conkey) = 1
      and (
        (parent_ns.nspname = 'public' and parent_table.relname = 'profiles')
        or (parent_ns.nspname = 'auth' and parent_table.relname = 'users')
      )
      and child_table.oid <> 'auth.users'::regclass
      and child_col.attname in ('created_by_user_id', 'modified_by_user_id')
  loop
    if fk.parent_schema = 'public' and fk.parent_table = 'profiles' then
      execute format(
        'select exists (select 1 from %I.%I where %I = any($1))',
        fk.child_schema, fk.child_table, fk.child_column
      ) into has_references using profile_ids;

      if has_references and replacement_profile_id is null then
        raise exception 'Cannot preserve profile audit references: no surviving profile exists.';
      end if;

      execute format(
        'update %I.%I set %I = $1 where %I = any($2)',
        fk.child_schema, fk.child_table, fk.child_column, fk.child_column
      ) using replacement_profile_id, profile_ids;
    else
      execute format(
        'select exists (select 1 from %I.%I where %I = any($1))',
        fk.child_schema, fk.child_table, fk.child_column
      ) into has_references using user_ids;

      if has_references and replacement_user_id is null then
        raise exception 'Cannot preserve Auth audit references: no surviving Auth user exists.';
      end if;

      execute format(
        'update %I.%I set %I = $1 where %I = any($2)',
        fk.child_schema, fk.child_table, fk.child_column, fk.child_column
      ) using replacement_user_id, user_ids;
    end if;
  end loop;

  -- Delete participant-owned rows only, not shared records such as captions.
  for fk in
    select
      child_ns.nspname as child_schema,
      child_table.relname as child_table,
      child_col.attname as child_column,
      parent_ns.nspname as parent_schema,
      parent_table.relname as parent_table
    from pg_constraint c
    join pg_class child_table on child_table.oid = c.conrelid
    join pg_namespace child_ns on child_ns.oid = child_table.relnamespace
    join pg_class parent_table on parent_table.oid = c.confrelid
    join pg_namespace parent_ns on parent_ns.oid = parent_table.relnamespace
    join pg_attribute child_col
      on child_col.attrelid = c.conrelid
     and child_col.attnum = c.conkey[1]
    where c.contype = 'f'
      and cardinality(c.conkey) = 1
      and (
        (parent_ns.nspname = 'public' and parent_table.relname = 'profiles')
        or (parent_ns.nspname = 'auth' and parent_table.relname = 'users')
      )
      and child_table.oid <> 'auth.users'::regclass
      and child_col.attname in ('profile_id', 'user_id')
  loop
    if fk.parent_schema = 'public' and fk.parent_table = 'profiles' then
      execute format(
        'delete from %I.%I where %I = any($1)',
        fk.child_schema, fk.child_table, fk.child_column
      ) using profile_ids;
    else
      execute format(
        'delete from %I.%I where %I = any($1)',
        fk.child_schema, fk.child_table, fk.child_column
      ) using user_ids;
    end if;
  end loop;

  delete from public.profiles where id = any(profile_ids);
  get diagnostics affected_count = row_count;
  raise notice 'Deleted % matched profile row(s).', affected_count;

  delete from auth.users where id = any(user_ids);
  get diagnostics affected_count = row_count;
  raise notice 'Deleted % matched Auth user row(s).', affected_count;
end;
$$;
