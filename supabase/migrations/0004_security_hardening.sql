-- ---------------------------------------------------------------------------
-- Security hardening (no schema change; safe to run more than once).
--
-- Audit result, December 2026: every table the app uses already has row-level
-- security ENABLED and FORCED, with owner-only select / insert / update /
-- delete policies keyed on `user_id = auth.uid()` (0001_init.sql). That
-- includes `ledgers.doc`, the whole-ledger document added in 0003: RLS works
-- on rows, and the `ledgers` row is only ever visible to its owner.
--
-- This migration adds three belts to those braces:
--
--   1. Re-asserts RLS + FORCE on the eleven tables, in case one was toggled
--      by hand in the dashboard.
--   2. Removes direct EXECUTE on the two trigger functions from the API roles.
--      They are trigger-only already (Postgres refuses to call a trigger
--      function directly), so this is defence in depth for the SECURITY
--      DEFINER one.
--   3. Fails loudly if ANY table in the `public` schema lacks RLS — so a table
--      added later without policies cannot ship silently readable through the
--      public anon key. Re-run this file after adding a table.
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
  tables text[] := array[
    'profiles', 'ledgers', 'categories', 'transactions', 'commitments',
    'people', 'receivables', 'goals', 'planned_transfers',
    'overtime_entries', 'merchant_rules'
  ];
begin
  foreach t in array tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;

do $$
declare
  missing text;
begin
  select string_agg(c.relname, ', ' order by c.relname)
    into missing
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'p')
     and not c.relrowsecurity;
  if missing is not null then
    raise exception 'Row-level security is OFF on public table(s): %. Enable it and add owner-only policies before shipping.', missing;
  end if;
end $$;
