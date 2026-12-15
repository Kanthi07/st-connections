-- ============================================================================
-- 002_fix_grants_and_username_login.sql
-- Run this in Supabase SQL Editor on existing projects created with 001.
-- Fixes:
--   1. Table/schema GRANTs for `anon` and `authenticated` (resolves 42501 permission denied)
--   2. Safe username -> email lookup RPC for Username OR Email login
--   3. Saves Cricket profile fields passed in signup user_metadata during trigger
-- ============================================================================

-- 1. Schema & table privileges (RLS policies still enforce row-level security)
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

-- 2. Resolve email from username (or email) so users can sign in with Username OR Email
create or replace function public.resolve_login_email(p_identifier text)
returns text
language plpgsql
stable
security definer
set search_path = public, auth
as $$
declare
  clean_id text;
  found_email text;
begin
  clean_id := lower(trim(leading '@' from trim(coalesce(p_identifier, ''))));
  if clean_id = '' then
    return null;
  end if;

  if position('@' in clean_id) > 0 then
    return clean_id;
  end if;

  select u.email
  into found_email
  from public.profiles p
  join auth.users u on u.id = p.id
  where lower(p.username) = clean_id
  limit 1;

  return found_email;
end;
$$;

grant execute on function public.resolve_login_email(text) to anon, authenticated;

-- 3. Persist cricket profile metadata in handle_new_user() even when email confirmation is ON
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
  meta jsonb;
  raw_role text;
  parsed_interests text[];
begin
  meta := coalesce(new.raw_user_meta_data, '{}'::jsonb);

  raw_name := coalesce(
    meta ->> 'full_name',
    meta ->> 'name',
    split_part(coalesce(new.email, 'player'), '@', 1),
    'Player'
  );

  base_username := regexp_replace(
    lower(coalesce(meta ->> 'username', split_part(coalesce(new.email, 'player'), '@', 1))),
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

  raw_role := coalesce(meta ->> 'player_role', 'All-Rounder');
  if raw_role = 'Batter' then
    raw_role := 'Batsman';
  end if;
  if raw_role not in ('Batsman', 'Bowler', 'All-Rounder', 'Wicketkeeper') then
    raw_role := 'All-Rounder';
  end if;

  if jsonb_typeof(meta -> 'interests') = 'array' then
    select coalesce(array_agg(elem), '{}')
    into parsed_interests
    from jsonb_array_elements_text(meta -> 'interests') as elem;
  else
    parsed_interests := '{}';
  end if;

  insert into public.profiles (
    id,
    player_uid,
    username,
    display_name,
    avatar_url,
    location,
    player_role,
    batting_style,
    bowling_style,
    experience,
    interests
  ) values (
    new.id,
    uid_candidate,
    candidate_username,
    raw_name,
    coalesce(meta ->> 'avatar_url', meta ->> 'picture'),
    nullif(trim(coalesce(meta ->> 'location', '')), ''),
    raw_role,
    coalesce(nullif(trim(meta ->> 'batting_style'), ''), 'Right-Handed'),
    coalesce(nullif(trim(meta ->> 'bowling_style'), ''), 'None'),
    coalesce(nullif(trim(meta ->> 'experience'), ''), 'Club'),
    parsed_interests
  )
  on conflict (id) do nothing;

  return new;
end;
$$;
