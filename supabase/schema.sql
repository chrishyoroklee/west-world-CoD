-- Dustfall: public leaderboard for a Supabase project.
-- Paste into the project's SQL editor and run it once. It is safe to run again after an update.
--
-- How it resists made-up scores
--   The browser never writes a score. It can only call the three functions at the end of this file, and they keep
--   the book themselves:
--     1. dustfall_start_run()    opens a run for the signed-in player and stamps the server's clock.
--     2. dustfall_report_wave()  is called as each loop begins. Loops must arrive in order, no sooner than the
--                                game's own spawn clock allows, with exactly the kills the earlier loops contain and
--                                no more bounty than those loops can pay.
--     3. dustfall_finish_run()   closes the run and applies the same limits to the final figures. Only a run that
--                                went through 1 and 2 can post, once, and only its player's best is kept.
--   So a score cannot be posted with one request, cannot be larger than perfect play allows, and cannot be reached
--   faster than the game can be played. It does not stop someone who modifies the game and then sits through a whole
--   run: nothing short of simulating the game on the server would. Rows that look wrong can be deleted in the
--   table editor.
--
-- The numbers in dustfall_wave() mirror src/game.js (startWave, updateWaves, TYPES, the bank's cash).
-- If you change those rules in the game, change them here too.

create table if not exists public.dustfall_scores (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  handle     text not null default '',
  score      integer not null check (score > 0),
  wave       integer not null,
  kills      integer not null,
  acc        integer not null,
  seconds    integer not null,
  updated_at timestamptz not null default now()
);
create index if not exists dustfall_scores_top on public.dustfall_scores (score desc);

create table if not exists public.dustfall_runs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  started_at  timestamptz not null default now(),
  wave        integer not null default 0,
  wave_at     timestamptz not null default now(),
  score       integer not null default 0,
  kills       integer not null default 0,
  finished_at timestamptz
);
create index if not exists dustfall_runs_user on public.dustfall_runs (user_id, started_at desc);

-- Everyone may read the board. Nobody writes to either table directly: there is no insert, update or delete policy.
alter table public.dustfall_scores enable row level security;
alter table public.dustfall_runs enable row level security;
drop policy if exists "The ledger is public" on public.dustfall_scores;
create policy "The ledger is public" on public.dustfall_scores for select to anon, authenticated using (true);
revoke all on public.dustfall_scores from anon, authenticated;
revoke all on public.dustfall_runs from anon, authenticated;
grant select on public.dustfall_scores to anon, authenticated;

-- What one loop of the game contains: how many enemies, the least time it can take from its first banner to the
-- next loop's, and the most bounty it can pay.
create or replace function public.dustfall_wave(w integer)
returns table (enemies integer, seconds numeric, top integer)
language plpgsql immutable set search_path = '' as $$
declare
  gunhands integer := 2 + 2 * w;
  bruisers integer := w / 2;
  riflemen integer := (w - 1) / 2;
  scatters integer := w / 3;
  n integer := gunhands + bruisers + riflemen + scatters;
  k integer := 0;
  pts integer := 0;
  v integer;
begin
  -- best case: every kill a head shot (+50), the streak multiplier climbing 1..8, cheapest targets first
  foreach v in array array_fill(150, array[gunhands]) || array_fill(200, array[scatters])
                  || array_fill(250, array[riflemen]) || array_fill(300, array[bruisers]) loop
    k := k + 1;
    pts := pts + v * least(k, 8);
  end loop;
  enemies := n;
  seconds := 1.5 + (n - 1) * greatest(0.6, 1.5 - 0.08 * w) + 5;  -- the spawn clock, then the lull before the next loop
  top := pts + 4 * (250 + 50 * w);                                 -- plus the four cash sacks in the bank
  return next;
end $$;

create or replace function public.dustfall_clean_handle(h text)
returns text language sql immutable set search_path = '' as $$
  select left(btrim(regexp_replace(regexp_replace(coalesce(h, ''), '[^[:alnum:] ._''-]', '', 'g'), '\s+', ' ', 'g')), 16)
$$;

create or replace function public.dustfall_start_run()
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  rid uuid;
begin
  if me is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  delete from public.dustfall_runs where user_id = me and started_at < now() - interval '1 day';
  if (select count(*) from public.dustfall_runs where user_id = me and started_at > now() - interval '1 hour') >= 60 then
    raise exception 'Too many runs this hour' using errcode = 'P0001';
  end if;
  insert into public.dustfall_runs (user_id) values (me) returning id into rid;
  return rid;
end $$;

create or replace function public.dustfall_report_wave(run uuid, wave integer, score integer, kills integer)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  r public.dustfall_runs%rowtype;
  need numeric := 0;
  n integer;
  top integer;
begin
  if me is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into r from public.dustfall_runs d where d.id = run and d.user_id = me for update;
  if not found or r.finished_at is not null then raise exception 'No such run' using errcode = 'P0001'; end if;
  if wave is distinct from r.wave + 1 then raise exception 'Loops out of order' using errcode = 'P0001'; end if;
  if r.wave > 0 then select w.seconds into need from public.dustfall_wave(r.wave) w; end if;
  if extract(epoch from now() - r.wave_at) < need * 0.85 then raise exception 'Too fast' using errcode = 'P0001'; end if;
  select coalesce(sum(w.enemies), 0), coalesce(sum(w.top), 0) into n, top
    from generate_series(1, r.wave) g, lateral public.dustfall_wave(g) w;
  if kills is distinct from n or score is null or score > top or score < 100 * n or score < r.score then
    raise exception 'Figures do not add up' using errcode = 'P0001';
  end if;
  update public.dustfall_runs d set wave = dustfall_report_wave.wave, wave_at = now(), score = dustfall_report_wave.score, kills = dustfall_report_wave.kills where d.id = run;
end $$;

create or replace function public.dustfall_finish_run(run uuid, score integer, wave integer, kills integer, shots integer, hits integer, handle text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  r public.dustfall_runs%rowtype;
  n0 integer;
  top0 integer;
  n1 integer;
  top1 integer;
  secs integer;
  name text := public.dustfall_clean_handle(handle);
  mine integer;
begin
  if me is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  select * into r from public.dustfall_runs d where d.id = run and d.user_id = me for update;
  if not found or r.finished_at is not null then raise exception 'No such run' using errcode = 'P0001'; end if;
  secs := extract(epoch from now() - r.started_at);
  if secs > 6 * 3600 then raise exception 'Run expired' using errcode = 'P0001'; end if;
  if wave is distinct from r.wave or r.wave < 1 then raise exception 'Loops out of order' using errcode = 'P0001'; end if;
  select coalesce(sum(w.enemies), 0), coalesce(sum(w.top), 0) into n0, top0
    from generate_series(1, r.wave - 1) g, lateral public.dustfall_wave(g) w;
  select w.enemies, w.top into n1, top1 from public.dustfall_wave(r.wave) w;
  if kills is null or score is null or shots is null or hits is null
     or kills < n0 or kills > n0 + n1
     or score < r.score or score > top0 + top1 or score < 100 * kills
     or hits < 0 or hits > shots or kills > 3 * hits then
    raise exception 'Figures do not add up' using errcode = 'P0001';
  end if;
  -- the kills claimed in the last loop cannot outrun the clock that spawned them
  if kills > n0 and extract(epoch from now() - r.wave_at) < (1.5 + (kills - n0 - 1) * greatest(0.6, 1.5 - 0.08 * r.wave)) * 0.85 then
    raise exception 'Too fast' using errcode = 'P0001';
  end if;
  update public.dustfall_runs d set finished_at = now(), score = dustfall_finish_run.score, kills = dustfall_finish_run.kills where d.id = run;
  if score > 0 then
    insert into public.dustfall_scores as s (user_id, handle, score, wave, kills, acc, seconds)
      values (me, name, score, wave, kills, case when shots > 0 then round(100.0 * hits / shots) else 0 end, secs)
      on conflict (user_id) do update
        set handle = excluded.handle, score = excluded.score, wave = excluded.wave, kills = excluded.kills,
            acc = excluded.acc, seconds = excluded.seconds, updated_at = now()
        where excluded.score > s.score;
  end if;
  update public.dustfall_scores s set handle = name where s.user_id = me and s.handle is distinct from name;
  select s.score into mine from public.dustfall_scores s where s.user_id = me;
  return json_build_object(
    'best', coalesce(mine, 0),
    'posted', coalesce(mine, 0) = score and score > 0,
    'rank', (select count(*) + 1 from public.dustfall_scores s where s.score > coalesce(mine, 0)));
end $$;

create or replace function public.dustfall_set_handle(handle text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.dustfall_scores s set handle = public.dustfall_clean_handle(dustfall_set_handle.handle) where s.user_id = auth.uid();
end $$;

-- Only signed-in players (anonymous sign-ins count) may call the functions that write.
revoke all on function public.dustfall_start_run() from public, anon;
revoke all on function public.dustfall_report_wave(uuid, integer, integer, integer) from public, anon;
revoke all on function public.dustfall_finish_run(uuid, integer, integer, integer, integer, integer, text) from public, anon;
revoke all on function public.dustfall_set_handle(text) from public, anon;
grant execute on function public.dustfall_start_run() to authenticated;
grant execute on function public.dustfall_report_wave(uuid, integer, integer, integer) to authenticated;
grant execute on function public.dustfall_finish_run(uuid, integer, integer, integer, integer, integer, text) to authenticated;
grant execute on function public.dustfall_set_handle(text) to authenticated;
