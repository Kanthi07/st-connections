-- ============================================================================
-- 003_match_lifecycle_and_atomic_create.sql
-- Adds:
--   1. Full match lifecycle states:
--      created, scheduled, live, innings_break, tied_super_over,
--      completed, abandoned, cancelled
--   2. Idempotency column (`client_request_id`) to prevent duplicate match creation
--   3. Lifecycle transition enforcement trigger (`enforce_match_lifecycle_transition`)
--   4. Atomic RPC `create_match_with_players` (prevents partial writes)
--   5. Atomic RPC `transition_match_status` (safe lifecycle transitions)
-- ============================================================================

-- 1. Columns for idempotency & human-readable scheduling/reason metadata
alter table public.matches
  add column if not exists client_request_id text,
  add column if not exists date_label text,
  add column if not exists time_label text,
  add column if not exists status_reason text,
  add column if not exists abandoned_at timestamptz,
  add column if not exists cancelled_at timestamptz;

create unique index if not exists idx_matches_created_by_client_request
  on public.matches (created_by, client_request_id)
  where client_request_id is not null;

-- 2. Expand status check constraint to include created & cancelled
do $$
declare
  c_name text;
begin
  for c_name in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname = 'matches'
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%status%'
  loop
    execute format('alter table public.matches drop constraint %I', c_name);
  end loop;
end;
$$;

alter table public.matches
  add constraint matches_status_lifecycle_check
  check (
    status in (
      'created',
      'scheduled',
      'live',
      'innings_break',
      'tied_super_over',
      'completed',
      'abandoned',
      'cancelled'
    )
  );

-- 3. Enforce valid lifecycle transitions on UPDATE
create or replace function public.enforce_match_lifecycle_transition()
returns trigger
language plpgsql
as $$
declare
  old_s text := lower(coalesce(old.status, 'created'));
  new_s text := lower(coalesce(new.status, 'created'));
begin
  if new_s = old_s then
    return new;
  end if;

  if old_s = 'created' and new_s in ('scheduled', 'live', 'cancelled') then
    null;
  elsif old_s = 'scheduled' and new_s in ('live', 'abandoned', 'cancelled') then
    null;
  elsif old_s in ('live', 'innings_break', 'tied_super_over')
    and new_s in ('live', 'innings_break', 'tied_super_over', 'completed', 'abandoned') then
    null;
  else
    raise exception 'Invalid match status transition from % to %', old_s, new_s;
  end if;

  if new_s = 'completed' and new.completed_at is null then
    new.completed_at := now();
  elsif new_s = 'abandoned' and new.abandoned_at is null then
    new.abandoned_at := now();
  elsif new_s = 'cancelled' and new.cancelled_at is null then
    new.cancelled_at := now();
  end if;

  return new;
end;
$$;

drop trigger if exists trg_matches_lifecycle on public.matches;
create trigger trg_matches_lifecycle
  before update of status on public.matches
  for each row execute function public.enforce_match_lifecycle_transition();

-- 4. Atomic Match + Match Players (+ optional Innings 1) Creation RPC
create or replace function public.create_match_with_players(p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_client_request_id text := nullif(trim(coalesce(p_payload ->> 'clientRequestId', '')), '');
  v_existing_id uuid;
  v_match_id uuid;
  v_team_a_id uuid;
  v_team_b_id uuid;
  v_tournament_id uuid;
  v_toss_winner_id uuid;
  v_bat_first_id uuid;
  v_bowl_first_id uuid;
  v_striker_id uuid;
  v_non_striker_id uuid;
  v_bowler_id uuid;
  v_keeper_id uuid;
  v_overs int;
  v_status text;
  v_toss_decision text;
  v_visibility text;
  v_player jsonb;
  v_player_id uuid;
  v_player_team_id uuid;
  v_seen_players uuid[] := '{}';
  v_team_a_xi_count int := 0;
  v_team_b_xi_count int := 0;
  v_scorers uuid[];
  v_scorer_item text;
begin
  if v_uid is null then
    raise exception 'Authentication required to create a match.';
  end if;

  -- Idempotency: return existing match if same creator resubmits same clientRequestId
  if v_client_request_id is not null then
    select id into v_existing_id
    from public.matches
    where created_by = v_uid
      and client_request_id = v_client_request_id
    limit 1;

    if v_existing_id is not null then
      return v_existing_id;
    end if;
  end if;

  -- Parse & validate team IDs
  begin
    v_team_a_id := (p_payload ->> 'teamAId')::uuid;
    v_team_b_id := (p_payload ->> 'teamBId')::uuid;
  exception when others then
    raise exception 'Valid Team A and Team B UUIDs are required.';
  end;

  if v_team_a_id is null or v_team_b_id is null then
    raise exception 'Both Team A and Team B must be selected.';
  end if;

  if v_team_a_id = v_team_b_id then
    raise exception 'Team A and Team B must be different teams.';
  end if;

  if not exists (select 1 from public.teams where id = v_team_a_id) then
    raise exception 'Team A does not exist.';
  end if;

  if not exists (select 1 from public.teams where id = v_team_b_id) then
    raise exception 'Team B does not exist.';
  end if;

  -- Optional tournament UUID
  if nullif(trim(coalesce(p_payload ->> 'tournamentId', '')), '') is not null then
    v_tournament_id := (p_payload ->> 'tournamentId')::uuid;
  end if;

  -- Validate overs
  v_overs := coalesce((p_payload ->> 'oversPerInnings')::int, 20);
  if v_overs <= 0 or v_overs > 100 then
    raise exception 'Overs per innings must be between 1 and 100.';
  end if;

  -- Validate initial creation status (never allow creating a match directly as completed/abandoned/cancelled)
  v_status := lower(coalesce(nullif(trim(p_payload ->> 'status'), ''), 'scheduled'));
  if v_status not in ('created', 'scheduled', 'live') then
    raise exception 'Initial match status must be created, scheduled, or live (got: %).', v_status;
  end if;

  v_visibility := lower(coalesce(nullif(trim(p_payload ->> 'visibility'), ''), 'public'));
  if v_visibility not in ('public', 'private') then
    v_visibility := 'public';
  end if;

  v_toss_decision := nullif(lower(trim(coalesce(p_payload ->> 'tossDecision', ''))), '');
  if v_toss_decision is not null and v_toss_decision not in ('bat', 'bowl') then
    raise exception 'Invalid toss decision: %', v_toss_decision;
  end if;

  if nullif(trim(coalesce(p_payload ->> 'tossWinnerTeamId', '')), '') is not null then
    v_toss_winner_id := (p_payload ->> 'tossWinnerTeamId')::uuid;
    if v_toss_winner_id not in (v_team_a_id, v_team_b_id) then
      raise exception 'Toss winner must be one of the participating teams.';
    end if;
  end if;

  if nullif(trim(coalesce(p_payload ->> 'firstInningsBattingTeamId', '')), '') is not null then
    v_bat_first_id := (p_payload ->> 'firstInningsBattingTeamId')::uuid;
  end if;
  if nullif(trim(coalesce(p_payload ->> 'firstInningsBowlingTeamId', '')), '') is not null then
    v_bowl_first_id := (p_payload ->> 'firstInningsBowlingTeamId')::uuid;
  end if;

  if v_bat_first_id is not null and v_bowl_first_id is not null and v_bat_first_id = v_bowl_first_id then
    raise exception 'Batting and bowling teams must be different.';
  end if;

  -- Build scorer_ids ensuring v_uid is included
  v_scorers := array[v_uid];
  if jsonb_typeof(p_payload -> 'scorerIds') = 'array' then
    for v_scorer_item in
      select jsonb_array_elements_text(p_payload -> 'scorerIds')
    loop
      begin
        if v_scorer_item::uuid <> all(v_scorers) then
          v_scorers := array_append(v_scorers, v_scorer_item::uuid);
        end if;
      exception when others then
        null;
      end;
    end loop;
  end if;

  -- Validate players payload BEFORE inserting anything
  if jsonb_typeof(p_payload -> 'players') <> 'array'
     or jsonb_array_length(p_payload -> 'players') = 0 then
    raise exception 'Match players are required when creating a match.';
  end if;

  for v_player in select * from jsonb_array_elements(p_payload -> 'players') loop
    begin
      v_player_id := (v_player ->> 'playerId')::uuid;
      v_player_team_id := (v_player ->> 'teamId')::uuid;
    exception when others then
      raise exception 'Each match player must include valid playerId and teamId UUIDs.';
    end;

    if v_player_team_id not in (v_team_a_id, v_team_b_id) then
      raise exception 'Player teamId % does not belong to Team A or Team B.', v_player_team_id;
    end if;

    if v_player_id = any(v_seen_players) then
      raise exception 'Duplicate player % cannot be assigned twice in the same match.', v_player_id;
    end if;

    if not exists (select 1 from public.profiles where id = v_player_id) then
      raise exception 'Player profile % does not exist.', v_player_id;
    end if;

    v_seen_players := array_append(v_seen_players, v_player_id);

    if coalesce((v_player ->> 'isPlayingXI')::boolean, true) then
      if v_player_team_id = v_team_a_id then
        v_team_a_xi_count := v_team_a_xi_count + 1;
      else
        v_team_b_xi_count := v_team_b_xi_count + 1;
      end if;
    end if;
  end loop;

  if v_team_a_xi_count = 0 or v_team_b_xi_count = 0 then
    raise exception 'Both Team A and Team B must have selected players.';
  end if;

  if v_status = 'live' and (v_team_a_xi_count <> 11 or v_team_b_xi_count <> 11) then
    raise exception 'Live matches require 11 Playing XI players per team (got % vs %).', v_team_a_xi_count, v_team_b_xi_count;
  end if;

  -- Optional opening players validation when starting live
  if nullif(trim(coalesce(p_payload ->> 'strikerId', '')), '') is not null then
    v_striker_id := (p_payload ->> 'strikerId')::uuid;
  end if;
  if nullif(trim(coalesce(p_payload ->> 'nonStrikerId', '')), '') is not null then
    v_non_striker_id := (p_payload ->> 'nonStrikerId')::uuid;
  end if;
  if nullif(trim(coalesce(p_payload ->> 'bowlerId', '')), '') is not null then
    v_bowler_id := (p_payload ->> 'bowlerId')::uuid;
  end if;
  if nullif(trim(coalesce(p_payload ->> 'wicketkeeperId', '')), '') is not null then
    v_keeper_id := (p_payload ->> 'wicketkeeperId')::uuid;
  end if;

  if v_status = 'live' and (v_striker_id is null or v_non_striker_id is null or v_bowler_id is null) then
    raise exception 'Striker, non-striker, and opening bowler are required to start a live match.';
  end if;

  if v_striker_id is not null and v_non_striker_id is not null and v_striker_id = v_non_striker_id then
    raise exception 'Striker and non-striker must be different players.';
  end if;

  -- 1. Insert match row
  insert into public.matches (
    created_by,
    scorer_ids,
    tournament_id,
    fixture_id,
    fixture_stage,
    fixture_round,
    fixture_match_number,
    fixture_group,
    team_a_id,
    team_b_id,
    format,
    match_type,
    overs_per_innings,
    venue,
    scheduled_at,
    date_label,
    time_label,
    toss_winner_team_id,
    toss_decision,
    first_innings_batting_team_id,
    first_innings_bowling_team_id,
    visibility,
    status,
    match_situation_text,
    live_state,
    client_request_id,
    last_scored_at
  ) values (
    v_uid,
    v_scorers,
    v_tournament_id,
    nullif(trim(coalesce(p_payload ->> 'fixtureId', '')), ''),
    nullif(trim(coalesce(p_payload ->> 'fixtureStage', '')), ''),
    case when p_payload ? 'fixtureRound' and (p_payload ->> 'fixtureRound') ~ '^\d+$' then (p_payload ->> 'fixtureRound')::int else null end,
    case when p_payload ? 'fixtureMatchNumber' and (p_payload ->> 'fixtureMatchNumber') ~ '^\d+$' then (p_payload ->> 'fixtureMatchNumber')::int else null end,
    nullif(trim(coalesce(p_payload ->> 'fixtureGroup', '')), ''),
    v_team_a_id,
    v_team_b_id,
    coalesce(nullif(trim(p_payload ->> 'format'), ''), 'T20'),
    coalesce(nullif(trim(p_payload ->> 'matchType'), ''), 'Friendly'),
    v_overs,
    nullif(trim(coalesce(p_payload ->> 'venue', '')), ''),
    case
      when nullif(trim(coalesce(p_payload ->> 'scheduledAt', '')), '') is not null
        then (p_payload ->> 'scheduledAt')::timestamptz
      else now()
    end,
    nullif(trim(coalesce(p_payload ->> 'dateLabel', '')), ''),
    nullif(trim(coalesce(p_payload ->> 'timeLabel', '')), ''),
    v_toss_winner_id,
    v_toss_decision,
    coalesce(v_bat_first_id, v_team_a_id),
    coalesce(v_bowl_first_id, v_team_b_id),
    v_visibility,
    v_status,
    nullif(trim(coalesce(p_payload ->> 'matchSituationText', '')), ''),
    coalesce(p_payload -> 'liveState', '{}'::jsonb),
    v_client_request_id,
    case when v_status = 'live' then now() else null end
  )
  returning id into v_match_id;

  -- 2. Insert all match_players atomically inside the same transaction
  insert into public.match_players (
    match_id,
    team_id,
    player_id,
    is_playing_xi,
    is_captain,
    is_wicketkeeper,
    batting_order
  )
  select
    v_match_id,
    (elem ->> 'teamId')::uuid,
    (elem ->> 'playerId')::uuid,
    coalesce((elem ->> 'isPlayingXI')::boolean, true),
    coalesce((elem ->> 'isCaptain')::boolean, false),
    coalesce((elem ->> 'isWicketkeeper')::boolean, false),
    case
      when elem ? 'battingOrder' and (elem ->> 'battingOrder') ~ '^\d+$'
        then (elem ->> 'battingOrder')::int
      else null
    end
  from jsonb_array_elements(p_payload -> 'players') as elem;

  -- 3. Initialize Innings #1 if starting directly in 'live' state
  if v_status = 'live' then
    insert into public.innings (
      match_id,
      innings_number,
      batting_team_id,
      bowling_team_id,
      status,
      striker_id,
      non_striker_id,
      current_bowler_id,
      wicketkeeper_id
    ) values (
      v_match_id,
      1,
      coalesce(v_bat_first_id, v_team_a_id),
      coalesce(v_bowl_first_id, v_team_b_id),
      'in_progress',
      v_striker_id,
      v_non_striker_id,
      v_bowler_id,
      v_keeper_id
    );
  end if;

  return v_match_id;
end;
$$;

grant execute on function public.create_match_with_players(jsonb) to authenticated;

-- 5. Safe Lifecycle Transition RPC
create or replace function public.transition_match_status(
  p_match_id uuid,
  p_next_status text,
  p_updates jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_next text := lower(trim(coalesce(p_next_status, '')));
  v_match public.matches%rowtype;
  v_winner_id uuid;
begin
  if v_uid is null or not public.is_match_scorer(p_match_id, v_uid) then
    raise exception 'Only the match creator or an authorized scorer can change match status.';
  end if;

  select * into v_match from public.matches where id = p_match_id for update;
  if not found then
    raise exception 'Match not found.';
  end if;

  if nullif(trim(coalesce(p_updates ->> 'winnerTeamId', '')), '') is not null then
    v_winner_id := (p_updates ->> 'winnerTeamId')::uuid;
  end if;

  update public.matches
  set
    status = v_next,
    status_reason = coalesce(nullif(trim(coalesce(p_updates ->> 'statusReason', '')), ''), status_reason),
    result_text = coalesce(nullif(trim(coalesce(p_updates ->> 'resultText', '')), ''), result_text),
    winner_team_id = coalesce(v_winner_id, winner_team_id),
    score_a = coalesce(nullif(trim(coalesce(p_updates ->> 'scoreA', '')), ''), score_a),
    overs_a = coalesce(nullif(trim(coalesce(p_updates ->> 'oversA', '')), ''), overs_a),
    score_b = coalesce(nullif(trim(coalesce(p_updates ->> 'scoreB', '')), ''), score_b),
    overs_b = coalesce(nullif(trim(coalesce(p_updates ->> 'oversB', '')), ''), overs_b),
    live_state = case when p_updates ? 'liveState' then (p_updates -> 'liveState') else live_state end,
    last_scored_at = case when v_next = 'live' then coalesce(last_scored_at, now()) else last_scored_at end
  where id = p_match_id;

  -- Initialize Innings #1 if transitioning into 'live' and no innings row exists yet
  if v_next = 'live' and not exists (
    select 1 from public.innings where match_id = p_match_id and innings_number = 1
  ) then
    insert into public.innings (
      match_id,
      innings_number,
      batting_team_id,
      bowling_team_id,
      status
    ) values (
      p_match_id,
      1,
      coalesce(v_match.first_innings_batting_team_id, v_match.team_a_id),
      coalesce(v_match.first_innings_bowling_team_id, v_match.team_b_id),
      'in_progress'
    );
  end if;

  return p_match_id;
end;
$$;

grant execute on function public.transition_match_status(uuid, text, jsonb) to authenticated;
