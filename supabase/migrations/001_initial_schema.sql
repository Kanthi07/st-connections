-- ============================================================================
-- 001_initial_schema.sql
-- Core MVP PostgreSQL Schema, RLS Policies, Triggers & Stream Overlay RPCs
-- Aligned with: profiles, teams, team_members, tournaments, tournament_teams,
--               matches, match_players, innings, deliveries
-- ============================================================================

-- Required for gen_random_uuid()
create extension if not exists pgcrypto;

-- ============================================================================
-- 1. UTILITY FUNCTIONS (updated_at & Player UID generator)
-- ============================================================================

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Generates unambiguous public Player UIDs in format: SP-XXXX-XXXX
create or replace function public.generate_player_uid()
returns text
language plpgsql
as $$
declare
  chars constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  chars_len constant int := length(chars);
  p1 text := '';
  p2 text := '';
  i int;
begin
  for i in 1..4 loop
    p1 := p1 || substr(chars, 1 + floor(random() * chars_len)::int, 1);
    p2 := p2 || substr(chars, 1 + floor(random() * chars_len)::int, 1);
  end loop;
  return 'SP-' || p1 || '-' || p2;
end;
$$;

-- ============================================================================
-- 2. IDENTITY & TEAMS
-- ============================================================================

-- Player profiles (1-to-1 with auth.users)
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  player_uid text not null unique default public.generate_player_uid(),
  username text not null unique,
  display_name text not null,
  avatar_url text,
  location text,
  player_role text not null default 'All-Rounder'
    check (player_role in ('Batsman', 'Bowler', 'All-Rounder', 'Wicketkeeper')),
  batting_style text not null default 'Right-Handed',
  bowling_style text not null default 'None',
  experience text default 'Club',
  interests text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_username_lowercase check (username = lower(trim(username)))
);

create index idx_profiles_player_uid on public.profiles (player_uid);
create index idx_profiles_username on public.profiles (username);

create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- Automatically provision a skeleton profile when a user signs up via Email or Google
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  raw_name text;
  base_username text;
  candidate_username text;
  uid_candidate text;
begin
  raw_name := coalesce(
    new.raw_user_meta_data ->> 'full_name',
    new.raw_user_meta_data ->> 'name',
    split_part(coalesce(new.email, 'player'), '@', 1),
    'Player'
  );

  base_username := regexp_replace(
    lower(coalesce(new.raw_user_meta_data ->> 'username', split_part(coalesce(new.email, 'player'), '@', 1))),
    '[^a-z0-9_]',
    '',
    'g'
  );
  if length(base_username) < 3 then
    base_username := 'player';
  end if;

  candidate_username := base_username;
  if exists (select 1 from public.profiles where username = candidate_username) then
    candidate_username := base_username || '_' || substr(replace(new.id::text, '-', ''), 1, 6);
  end if;

  loop
    uid_candidate := public.generate_player_uid();
    exit when not exists (select 1 from public.profiles where player_uid = uid_candidate);
  end loop;

  insert into public.profiles (
    id,
    player_uid,
    username,
    display_name,
    avatar_url
  ) values (
    new.id,
    uid_candidate,
    candidate_username,
    raw_name,
    coalesce(new.raw_user_meta_data ->> 'avatar_url', new.raw_user_meta_data ->> 'picture')
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Teams
create table public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  short_name text,
  description text,
  logo_url text,
  location text,
  owner_id uuid not null references public.profiles(id) on delete restrict,
  captain_id uuid not null references public.profiles(id) on delete restrict,
  invite_code text unique default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_teams_owner_id on public.teams (owner_id);
create index idx_teams_captain_id on public.teams (captain_id);
create index idx_teams_name on public.teams (name);

create trigger trg_teams_updated_at
  before update on public.teams
  for each row execute function public.set_updated_at();

-- Team Members (with invitation status)
create table public.team_members (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  player_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'Player',
  is_captain boolean not null default false,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'rejected')),
  invited_by uuid references public.profiles(id) on delete set null,
  joined_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (team_id, player_id)
);

create index idx_team_members_team_id on public.team_members (team_id, status);
create index idx_team_members_player_id on public.team_members (player_id, status);

create trigger trg_team_members_updated_at
  before update on public.team_members
  for each row execute function public.set_updated_at();

-- Prevent invited players from modifying team_id, player_id, or promoting themselves to captain
create or replace function public.guard_team_member_self_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not public.is_team_manager(old.team_id, auth.uid()) then
    if new.team_id <> old.team_id
      or new.player_id <> old.player_id
      or new.is_captain <> old.is_captain
      or new.role <> old.role then
      raise exception 'Only team owners or captains can modify member roles or team assignment';
    end if;
    if new.status = 'accepted' and old.status <> 'accepted' and new.joined_at is null then
      new.joined_at := now();
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_team_members_guard_self_update
  before update on public.team_members
  for each row execute function public.guard_team_member_self_update();

-- ============================================================================
-- 3. TOURNAMENTS
-- ============================================================================

create table public.tournaments (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  short_name text,
  description text,
  logo_url text,
  banner_url text,
  organizer_id uuid not null references public.profiles(id) on delete restrict,
  city text,
  venue text,
  grounds text[] not null default '{}',
  format_type text not null default 'LEAGUE'
    check (format_type in ('LEAGUE', 'KNOCKOUT', 'GROUPS_PLAYOFFS')),
  match_format text not null default 'T20',
  overs_per_innings int not null default 20 check (overs_per_innings > 0),
  players_per_side int not null default 11 check (players_per_side > 0),
  max_squad_size int not null default 20 check (max_squad_size >= players_per_side),
  ball_type text not null default 'Leather',
  points_win int not null default 2,
  points_tie int not null default 1,
  points_no_result int not null default 1,
  points_loss int not null default 0,
  rules jsonb not null default '{}'::jsonb,
  registration_mode text not null default 'open'
    check (registration_mode in ('open', 'invite_only')),
  max_teams int not null default 8 check (max_teams >= 2),
  start_date date,
  end_date date,
  registration_deadline date,
  visibility text not null default 'public'
    check (visibility in ('public', 'private')),
  status text not null default 'draft'
    check (status in ('draft', 'published', 'in_progress', 'completed', 'cancelled')),
  last_saved_step int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_tournaments_organizer_id on public.tournaments (organizer_id);
create index idx_tournaments_status_vis on public.tournaments (visibility, status);

create trigger trg_tournaments_updated_at
  before update on public.tournaments
  for each row execute function public.set_updated_at();

create table public.tournament_teams (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  team_id uuid not null references public.teams(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'rejected')),
  registration_type text not null default 'invitation'
    check (registration_type in ('invitation', 'application')),
  invited_by uuid references public.profiles(id) on delete set null,
  group_name text,
  registered_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tournament_id, team_id)
);

create index idx_tournament_teams_tournament on public.tournament_teams (tournament_id, status);
create index idx_tournament_teams_team on public.tournament_teams (team_id, status);

create trigger trg_tournament_teams_updated_at
  before update on public.tournament_teams
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 4. SCORING CORE (matches, match_players, innings, deliveries)
-- ============================================================================

create table public.matches (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references public.profiles(id) on delete restrict,
  scorer_ids uuid[] not null default '{}',
  tournament_id uuid references public.tournaments(id) on delete set null,
  fixture_id text,
  fixture_stage text,
  fixture_round int,
  fixture_match_number int,
  fixture_group text,
  team_a_id uuid not null references public.teams(id) on delete restrict,
  team_b_id uuid not null references public.teams(id) on delete restrict,
  format text not null default 'T20',
  match_type text not null default 'Friendly',
  overs_per_innings int not null default 20 check (overs_per_innings > 0),
  venue text,
  scheduled_at timestamptz,
  toss_winner_team_id uuid references public.teams(id) on delete set null,
  toss_decision text check (toss_decision in ('bat', 'bowl')),
  first_innings_batting_team_id uuid references public.teams(id) on delete set null,
  first_innings_bowling_team_id uuid references public.teams(id) on delete set null,
  visibility text not null default 'public'
    check (visibility in ('public', 'private')),
  status text not null default 'scheduled'
    check (status in ('scheduled', 'live', 'innings_break', 'tied_super_over', 'completed', 'abandoned')),
  winner_team_id uuid references public.teams(id) on delete set null,
  player_of_match_id uuid references public.profiles(id) on delete set null,
  result_text text,
  match_situation_text text,
  score_a text not null default '0/0',
  overs_a text not null default '0.0 Ov',
  score_b text not null default '-/-',
  overs_b text not null default 'Yet to bat',
  live_state jsonb not null default '{}'::jsonb,
  overlay_token uuid not null default gen_random_uuid(),
  last_scored_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint matches_distinct_teams check (team_a_id <> team_b_id)
);

create index idx_matches_status_vis on public.matches (visibility, status, created_at desc);
create index idx_matches_tournament_id on public.matches (tournament_id);
create index idx_matches_created_by on public.matches (created_by);
create index idx_matches_scorer_ids_gin on public.matches using gin (scorer_ids);
create index idx_matches_overlay_lookup on public.matches (id, overlay_token);

create trigger trg_matches_updated_at
  before update on public.matches
  for each row execute function public.set_updated_at();

-- Ensure created_by is always included in scorer_ids on insert
create or replace function public.ensure_creator_is_scorer()
returns trigger
language plpgsql
as $$
begin
  if new.scorer_ids is null or array_length(new.scorer_ids, 1) is null then
    new.scorer_ids := array[new.created_by];
  elsif not (new.created_by = any(new.scorer_ids)) then
    new.scorer_ids := array_append(new.scorer_ids, new.created_by);
  end if;
  return new;
end;
$$;

create trigger trg_matches_ensure_creator_scorer
  before insert on public.matches
  for each row execute function public.ensure_creator_is_scorer();

-- Playing XI and match squad roles
create table public.match_players (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches(id) on delete cascade,
  team_id uuid not null references public.teams(id) on delete cascade,
  player_id uuid not null references public.profiles(id) on delete cascade,
  is_playing_xi boolean not null default true,
  is_captain boolean not null default false,
  is_wicketkeeper boolean not null default false,
  batting_order int,
  created_at timestamptz not null default now(),
  unique (match_id, player_id)
);

create index idx_match_players_match_team on public.match_players (match_id, team_id);
create index idx_match_players_player on public.match_players (player_id);

-- Innings (supports 1st, 2nd, and 3+ for Super Overs)
create table public.innings (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches(id) on delete cascade,
  innings_number int not null check (innings_number >= 1),
  is_super_over boolean not null default false,
  super_over_number int,
  batting_team_id uuid not null references public.teams(id) on delete restrict,
  bowling_team_id uuid not null references public.teams(id) on delete restrict,
  total_runs int not null default 0 check (total_runs >= 0),
  total_wickets int not null default 0 check (total_wickets >= 0 and total_wickets <= 10),
  legal_balls int not null default 0 check (legal_balls >= 0),
  extras_total int not null default 0 check (extras_total >= 0),
  extras_wides int not null default 0 check (extras_wides >= 0),
  extras_no_balls int not null default 0 check (extras_no_balls >= 0),
  extras_byes int not null default 0 check (extras_byes >= 0),
  extras_leg_byes int not null default 0 check (extras_leg_byes >= 0),
  extras_penalty int not null default 0 check (extras_penalty >= 0),
  target_runs int,
  status text not null default 'in_progress'
    check (status in ('not_started', 'in_progress', 'completed')),
  striker_id uuid references public.profiles(id) on delete set null,
  non_striker_id uuid references public.profiles(id) on delete set null,
  current_bowler_id uuid references public.profiles(id) on delete set null,
  wicketkeeper_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (match_id, innings_number)
);

create index idx_innings_match_id on public.innings (match_id, innings_number);

create trigger trg_innings_updated_at
  before update on public.innings
  for each row execute function public.set_updated_at();

-- Ball-by-ball deliveries (source of truth for scorecards & career stats)
create table public.deliveries (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches(id) on delete cascade,
  innings_id uuid not null references public.innings(id) on delete cascade,
  sequence_number int not null check (sequence_number > 0),
  over_number int not null check (over_number >= 0),
  ball_in_over int not null check (ball_in_over >= 0),
  striker_id uuid not null references public.profiles(id) on delete restrict,
  non_striker_id uuid not null references public.profiles(id) on delete restrict,
  bowler_id uuid not null references public.profiles(id) on delete restrict,
  runs_off_bat int not null default 0 check (runs_off_bat >= 0),
  extra_runs int not null default 0 check (extra_runs >= 0),
  total_runs int generated always as (runs_off_bat + extra_runs) stored,
  extra_type text check (extra_type in ('wide', 'no_ball', 'bye', 'leg_bye', 'penalty')),
  is_legal_delivery boolean not null default true,
  is_wicket boolean not null default false,
  dismissal_type text check (
    dismissal_type in (
      'bowled', 'caught', 'lbw', 'run_out', 'stumped',
      'hit_wicket', 'retired_hurt', 'retired_out', 'obstructing_field'
    )
  ),
  dismissed_player_id uuid references public.profiles(id) on delete set null,
  fielder_id uuid references public.profiles(id) on delete set null,
  ball_label text not null,
  commentary text,
  is_undone boolean not null default false,
  scored_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (innings_id, sequence_number)
);

create index idx_deliveries_match_innings on public.deliveries (match_id, innings_id, sequence_number);
create index idx_deliveries_striker on public.deliveries (striker_id) where not is_undone;
create index idx_deliveries_bowler on public.deliveries (bowler_id) where not is_undone;

-- ============================================================================
-- 5. RLS AUTHORIZATION HELPERS
-- ============================================================================

create or replace function public.is_team_manager(p_team_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.teams t
    where t.id = p_team_id
      and (t.owner_id = p_user_id or t.captain_id = p_user_id)
  );
$$;

create or replace function public.is_tournament_organizer(p_tournament_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.tournaments tr
    where tr.id = p_tournament_id
      and tr.organizer_id = p_user_id
  );
$$;

create or replace function public.is_match_scorer(p_match_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.matches m
    where m.id = p_match_id
      and (m.created_by = p_user_id or p_user_id = any(m.scorer_ids))
  );
$$;

create or replace function public.can_read_match(p_match_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.matches m
    where m.id = p_match_id
      and (
        m.visibility = 'public'
        or m.created_by = p_user_id
        or (p_user_id is not null and p_user_id = any(m.scorer_ids))
        or exists (
          select 1 from public.match_players mp
          where mp.match_id = m.id and mp.player_id = p_user_id
        )
      )
  );
$$;

create or replace function public.can_read_tournament(p_tournament_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.tournaments tr
    where tr.id = p_tournament_id
      and (
        (tr.visibility = 'public' and tr.status <> 'draft')
        or tr.organizer_id = p_user_id
      )
  );
$$;

-- ============================================================================
-- 6. ROW-LEVEL SECURITY (RLS) POLICIES
-- ============================================================================

alter table public.profiles enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.tournaments enable row level security;
alter table public.tournament_teams enable row level security;
alter table public.matches enable row level security;
alter table public.match_players enable row level security;
alter table public.innings enable row level security;
alter table public.deliveries enable row level security;

-- PROFILES
create policy "profiles_select_public"
  on public.profiles for select
  using (true);

create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- TEAMS
create policy "teams_select_public"
  on public.teams for select
  using (true);

create policy "teams_insert_authenticated"
  on public.teams for insert
  to authenticated
  with check (owner_id = auth.uid() and captain_id = auth.uid());

create policy "teams_update_manager"
  on public.teams for update
  to authenticated
  using (public.is_team_manager(id, auth.uid()))
  with check (public.is_team_manager(id, auth.uid()));

create policy "teams_delete_owner"
  on public.teams for delete
  to authenticated
  using (owner_id = auth.uid());

-- TEAM MEMBERS
create policy "team_members_select_public"
  on public.team_members for select
  using (true);

create policy "team_members_insert_manager"
  on public.team_members for insert
  to authenticated
  with check (public.is_team_manager(team_id, auth.uid()));

-- Captain/owner can edit any member; invited player can accept/reject their own invite
create policy "team_members_update_manager_or_self"
  on public.team_members for update
  to authenticated
  using (
    public.is_team_manager(team_id, auth.uid())
    or player_id = auth.uid()
  )
  with check (
    public.is_team_manager(team_id, auth.uid())
    or (player_id = auth.uid() and status in ('accepted', 'rejected'))
  );

create policy "team_members_delete_manager_or_self"
  on public.team_members for delete
  to authenticated
  using (
    public.is_team_manager(team_id, auth.uid())
    or player_id = auth.uid()
  );

-- TOURNAMENTS
create policy "tournaments_select_visible"
  on public.tournaments for select
  using (public.can_read_tournament(id, auth.uid()));

create policy "tournaments_insert_organizer"
  on public.tournaments for insert
  to authenticated
  with check (organizer_id = auth.uid());

create policy "tournaments_update_organizer"
  on public.tournaments for update
  to authenticated
  using (organizer_id = auth.uid())
  with check (organizer_id = auth.uid());

create policy "tournaments_delete_organizer"
  on public.tournaments for delete
  to authenticated
  using (organizer_id = auth.uid());

-- TOURNAMENT TEAMS
create policy "tournament_teams_select_visible"
  on public.tournament_teams for select
  using (
    public.can_read_tournament(tournament_id, auth.uid())
    or public.is_team_manager(team_id, auth.uid())
  );

-- Organizer can invite any team; team captain/owner can apply to open tournaments
create policy "tournament_teams_insert_organizer_or_captain_apply"
  on public.tournament_teams for insert
  to authenticated
  with check (
    public.is_tournament_organizer(tournament_id, auth.uid())
    or (
      public.is_team_manager(team_id, auth.uid())
      and registration_type = 'application'
      and status = 'pending'
    )
  );

-- Organizer can accept/reject/seed groups; invited team captain can accept/reject invite
create policy "tournament_teams_update_organizer_or_captain"
  on public.tournament_teams for update
  to authenticated
  using (
    public.is_tournament_organizer(tournament_id, auth.uid())
    or public.is_team_manager(team_id, auth.uid())
  )
  with check (
    public.is_tournament_organizer(tournament_id, auth.uid())
    or (
      public.is_team_manager(team_id, auth.uid())
      and registration_type = 'invitation'
      and status in ('accepted', 'rejected')
    )
  );

create policy "tournament_teams_delete_organizer_or_captain"
  on public.tournament_teams for delete
  to authenticated
  using (
    public.is_tournament_organizer(tournament_id, auth.uid())
    or public.is_team_manager(team_id, auth.uid())
  );

-- MATCHES
create policy "matches_select_visible"
  on public.matches for select
  using (public.can_read_match(id, auth.uid()));

create policy "matches_insert_authenticated"
  on public.matches for insert
  to authenticated
  with check (created_by = auth.uid());

create policy "matches_update_scorer_only"
  on public.matches for update
  to authenticated
  using (public.is_match_scorer(id, auth.uid()))
  with check (public.is_match_scorer(id, auth.uid()));

create policy "matches_delete_creator_only"
  on public.matches for delete
  to authenticated
  using (created_by = auth.uid());

-- MATCH PLAYERS (Playing XI)
create policy "match_players_select_visible"
  on public.match_players for select
  using (public.can_read_match(match_id, auth.uid()));

create policy "match_players_write_scorer_only"
  on public.match_players for all
  to authenticated
  using (public.is_match_scorer(match_id, auth.uid()))
  with check (public.is_match_scorer(match_id, auth.uid()));

-- INNINGS
create policy "innings_select_visible"
  on public.innings for select
  using (public.can_read_match(match_id, auth.uid()));

create policy "innings_write_scorer_only"
  on public.innings for all
  to authenticated
  using (public.is_match_scorer(match_id, auth.uid()))
  with check (public.is_match_scorer(match_id, auth.uid()));

-- DELIVERIES (Authorized scorers only for insert/update/undo/delete)
create policy "deliveries_select_visible"
  on public.deliveries for select
  using (public.can_read_match(match_id, auth.uid()));

create policy "deliveries_insert_scorer_only"
  on public.deliveries for insert
  to authenticated
  with check (
    public.is_match_scorer(match_id, auth.uid())
    and scored_by = auth.uid()
  );

create policy "deliveries_update_scorer_only"
  on public.deliveries for update
  to authenticated
  using (public.is_match_scorer(match_id, auth.uid()))
  with check (public.is_match_scorer(match_id, auth.uid()));

create policy "deliveries_delete_scorer_only"
  on public.deliveries for delete
  to authenticated
  using (public.is_match_scorer(match_id, auth.uid()));

-- ============================================================================
-- 7. STREAM OVERLAY RPCs (Read-Only Token Access + Token Rotation)
-- ============================================================================

-- Read-only snapshot for OBS / Prism Live Browser Source (?token=...)
-- Returns only public scoreboard fields (never user emails or private data)
create or replace function public.get_overlay_snapshot(p_match_id uuid, p_token uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  select jsonb_build_object(
    'matchId', m.id,
    'status', m.status,
    'format', m.format,
    'oversPerInnings', m.overs_per_innings,
    'venue', m.venue,
    'teamA', jsonb_build_object(
      'id', ta.id,
      'name', ta.name,
      'shortName', ta.short_name,
      'logoUrl', ta.logo_url
    ),
    'teamB', jsonb_build_object(
      'id', tb.id,
      'name', tb.name,
      'shortName', tb.short_name,
      'logoUrl', tb.logo_url
    ),
    'scoreA', m.score_a,
    'oversA', m.overs_a,
    'scoreB', m.score_b,
    'oversB', m.overs_b,
    'matchSituationText', m.match_situation_text,
    'resultText', m.result_text,
    'liveState', m.live_state,
    'lastScoredAt', m.last_scored_at
  )
  into result
  from public.matches m
  join public.teams ta on ta.id = m.team_a_id
  join public.teams tb on tb.id = m.team_b_id
  where m.id = p_match_id
    and m.overlay_token = p_token;

  return result;
end;
$$;

grant execute on function public.get_overlay_snapshot(uuid, uuid) to anon, authenticated;

-- Allows an authorized scorer to revoke/rotate a match's stream overlay URL
create or replace function public.rotate_match_overlay_token(p_match_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_token uuid;
begin
  if auth.uid() is null or not public.is_match_scorer(p_match_id, auth.uid()) then
    raise exception 'Only authorized match scorers can rotate the overlay token';
  end if;

  update public.matches
  set overlay_token = gen_random_uuid()
  where id = p_match_id
  returning overlay_token into new_token;

  return new_token;
end;
$$;

grant execute on function public.rotate_match_overlay_token(uuid) to authenticated;

-- ============================================================================
-- 8. TABLE GRANTS & REALTIME PUBLICATION (for live scores & stream overlays)
-- ============================================================================

grant usage on schema public to anon, authenticated;

grant select on
  public.profiles,
  public.teams,
  public.team_members,
  public.tournaments,
  public.tournament_teams,
  public.matches,
  public.match_players,
  public.innings,
  public.deliveries
to anon;

grant select, insert, update, delete on
  public.profiles,
  public.teams,
  public.team_members,
  public.tournaments,
  public.tournament_teams,
  public.matches,
  public.match_players,
  public.innings,
  public.deliveries
to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'matches'
    ) then
      alter publication supabase_realtime add table public.matches;
    end if;

    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'innings'
    ) then
      alter publication supabase_realtime add table public.innings;
    end if;

    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'deliveries'
    ) then
      alter publication supabase_realtime add table public.deliveries;
    end if;
  end if;
end;
$$;
