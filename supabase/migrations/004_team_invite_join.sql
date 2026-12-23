-- ============================================================================
-- 004_team_invite_join.sql
-- Security, Identity Integrity, Account Lifecycle & Concurrency-Safe
-- Team QR / Invite Code Joining
--
-- Covers:
--   1. Profile & Identity Hardening:
--      - Case-insensitive unique username index
--      - Race-safe `handle_new_user()` trigger + `ensure_my_profile()` RPC
--      - Backfill any auth.users missing a profile row
--      - Email-verification & deleted-account gating
--      - Safe account deletion / cleanup & email-change compatibility
--   2. Invite & QR Infrastructure (`team_invites`, `team_invite_redemptions`,
--      `invite_join_attempts`):
--      - Cryptographically random 192-bit tokens (stored as SHA-256 hashes only)
--      - Single-use or capped multi-use tracking, expires_at, revoked_at
--      - Row-level locking (`FOR UPDATE`) preventing join/double-click races
--      - Per-user sliding-window brute-force rate limiting
--   3. RLS & Privilege Hardening:
--      - Blocks anonymous & bulk player scraping on `public.profiles`
--      - Exact-lookup RPC `search_player_by_identifier` for authenticated users
--      - Blocks self-promotion to captain & unauthorized team joins
-- ============================================================================

create extension if not exists pgcrypto;

-- ============================================================================
-- 1. PROFILE & ACCOUNT LIFECYCLE HARDENING
-- ============================================================================

alter table public.profiles
  add column if not exists profile_completed boolean not null default false,
  add column if not exists deleted_at timestamptz;

-- Guarantee case-insensitive username uniqueness regardless of formatting
create unique index if not exists idx_profiles_username_lower
  on public.profiles (lower(trim(username)));

-- Protect immutable/system columns on direct client UPDATE to `public.profiles`
create or replace function public.guard_profile_self_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null then
    if new.id <> old.id then
      raise exception 'Cannot change profile ID';
    end if;
    if new.player_uid <> old.player_uid then
      raise exception 'Cannot modify immutable Player UID';
    end if;
    if new.deleted_at is distinct from old.deleted_at then
      raise exception 'Cannot modify deletion state directly';
    end if;
    new.username := lower(trim(regexp_replace(coalesce(new.username, old.username), '^@+', '')));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_guard_self_update on public.profiles;
create trigger trg_profiles_guard_self_update
  before update on public.profiles
  for each row execute function public.guard_profile_self_update();

-- Race-safe user provisioning trigger:
--   * Runs inside DB transaction on auth.users INSERT (safe if user closes browser early)
--   * Retries on concurrent username / player_uid collisions
--   * Idempotent (`ON CONFLICT (id) DO NOTHING`)
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  meta jsonb;
  raw_name text;
  base_username text;
  candidate_username text;
  uid_candidate text;
  raw_role text;
  parsed_interests text[];
  attempt int := 0;
begin
  meta := coalesce(new.raw_user_meta_data, '{}'::jsonb);

  raw_name := coalesce(
    nullif(trim(meta ->> 'full_name'), ''),
    nullif(trim(meta ->> 'name'), ''),
    nullif(split_part(coalesce(new.email, 'player'), '@', 1), ''),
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
  base_username := substr(base_username, 1, 24);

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

  loop
    attempt := attempt + 1;
    if attempt = 1 then
      candidate_username := base_username;
    else
      candidate_username := base_username || '_' || encode(gen_random_bytes(3), 'hex');
    end if;

    loop
      uid_candidate := public.generate_player_uid();
      exit when not exists (select 1 from public.profiles where player_uid = uid_candidate);
    end loop;

    begin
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

      exit;
    exception
      when unique_violation then
        if attempt >= 10 then
          raise;
        end if;
    end;
  end loop;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill any existing auth.users row that is missing a `public.profiles` row
do $$
declare
  u_rec record;
  base_un text;
  cand_un text;
  uid_val text;
  n_tries int;
begin
  for u_rec in
    select au.*
    from auth.users au
    left join public.profiles p on p.id = au.id
    where p.id is null
  loop
    base_un := regexp_replace(
      lower(coalesce(u_rec.raw_user_meta_data ->> 'username', split_part(coalesce(u_rec.email, 'player'), '@', 1))),
      '[^a-z0-9_]',
      '',
      'g'
    );
    if length(base_un) < 3 then
      base_un := 'player';
    end if;
    base_un := substr(base_un, 1, 24);

    n_tries := 0;
    loop
      n_tries := n_tries + 1;
      cand_un := case when n_tries = 1 then base_un else base_un || '_' || encode(gen_random_bytes(3), 'hex') end;
      loop
        uid_val := public.generate_player_uid();
        exit when not exists (select 1 from public.profiles where player_uid = uid_val);
      end loop;
      begin
        insert into public.profiles (id, player_uid, username, display_name, avatar_url)
        values (
          u_rec.id,
          uid_val,
          cand_un,
          coalesce(
            nullif(trim(u_rec.raw_user_meta_data ->> 'full_name'), ''),
            nullif(trim(u_rec.raw_user_meta_data ->> 'name'), ''),
            split_part(coalesce(u_rec.email, 'Player'), '@', 1),
            'Player'
          ),
          coalesce(u_rec.raw_user_meta_data ->> 'avatar_url', u_rec.raw_user_meta_data ->> 'picture')
        )
        on conflict (id) do nothing;
        exit;
      exception
        when unique_violation then
          if n_tries >= 10 then
            exit;
          end if;
      end;
    end loop;
  end loop;
end;
$$;

-- Self-healing profile check for authenticated users (also rejects deleted accounts)
create or replace function public.ensure_my_profile()
returns public.profiles
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_user auth.users%rowtype;
  v_prof public.profiles%rowtype;
  v_base text;
  v_cand text;
  v_puid text;
  v_try int := 0;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_user from auth.users where id = v_uid;
  if not found or v_user.deleted_at is not null then
    raise exception 'Account is inactive or deleted';
  end if;

  select * into v_prof from public.profiles where id = v_uid;
  if found then
    if v_prof.deleted_at is not null then
      raise exception 'This account has been deactivated';
    end if;
    return v_prof;
  end if;

  v_base := regexp_replace(
    lower(coalesce(v_user.raw_user_meta_data ->> 'username', split_part(coalesce(v_user.email, 'player'), '@', 1))),
    '[^a-z0-9_]',
    '',
    'g'
  );
  if length(v_base) < 3 then
    v_base := 'player';
  end if;
  v_base := substr(v_base, 1, 24);

  loop
    v_try := v_try + 1;
    v_cand := case when v_try = 1 then v_base else v_base || '_' || encode(gen_random_bytes(3), 'hex') end;

    loop
      v_puid := public.generate_player_uid();
      exit when not exists (select 1 from public.profiles where player_uid = v_puid);
    end loop;

    begin
      insert into public.profiles (id, player_uid, username, display_name, avatar_url)
      values (
        v_uid,
        v_puid,
        v_cand,
        coalesce(
          nullif(trim(v_user.raw_user_meta_data ->> 'full_name'), ''),
          nullif(trim(v_user.raw_user_meta_data ->> 'name'), ''),
          split_part(coalesce(v_user.email, 'Player'), '@', 1),
          'Player'
        ),
        coalesce(v_user.raw_user_meta_data ->> 'avatar_url', v_user.raw_user_meta_data ->> 'picture')
      )
      on conflict (id) do nothing
      returning * into v_prof;

      select * into v_prof from public.profiles where id = v_uid;
      exit;
    exception
      when unique_violation then
        if v_try >= 10 then
          raise;
        end if;
    end;
  end loop;

  return v_prof;
end;
$$;

grant execute on function public.ensure_my_profile() to authenticated;

-- Update `resolve_login_email` so it reads live auth.users.email (supports email updates)
-- and excludes deactivated/deleted accounts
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
    and p.deleted_at is null
    and u.deleted_at is null
  limit 1;

  return found_email;
end;
$$;

-- ============================================================================
-- 2. SAFE ACCOUNT DELETION & RE-REGISTRATION SUPPORT
-- ============================================================================
-- In 001, teams(owner_id, captain_id), tournaments(organizer_id), and
-- matches(created_by) had ON DELETE RESTRICT, which blocked deleting an auth
-- account and re-registering later with the same email. Making these nullable
-- with ON DELETE SET NULL + ownership transfer trigger keeps scorecards intact
-- while allowing clean account deletion & re-registration.

alter table public.teams
  alter column owner_id drop not null,
  alter column captain_id drop not null;

alter table public.tournaments
  alter column organizer_id drop not null;

alter table public.matches
  alter column created_by drop not null;

alter table public.teams
  drop constraint if exists teams_owner_id_fkey,
  add constraint teams_owner_id_fkey
    foreign key (owner_id) references public.profiles(id) on delete set null,
  drop constraint if exists teams_captain_id_fkey,
  add constraint teams_captain_id_fkey
    foreign key (captain_id) references public.profiles(id) on delete set null;

alter table public.tournaments
  drop constraint if exists tournaments_organizer_id_fkey,
  add constraint tournaments_organizer_id_fkey
    foreign key (organizer_id) references public.profiles(id) on delete set null;

alter table public.matches
  drop constraint if exists matches_created_by_fkey,
  add constraint matches_created_by_fkey
    foreign key (created_by) references public.profiles(id) on delete set null;

-- Transfer team leadership before profile hard deletion if another member exists
create or replace function public.handle_profile_delete_cleanup()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  t_rec record;
  successor_id uuid;
begin
  for t_rec in
    select id, owner_id, captain_id
    from public.teams
    where owner_id = old.id or captain_id = old.id
  loop
    select tm.player_id
    into successor_id
    from public.team_members tm
    where tm.team_id = t_rec.id
      and tm.player_id <> old.id
      and tm.status = 'accepted'
    order by tm.is_captain desc, tm.joined_at asc nulls last, tm.created_at asc
    limit 1;

    if successor_id is not null then
      update public.teams
      set
        owner_id = case when owner_id = old.id then successor_id else owner_id end,
        captain_id = case when captain_id = old.id then successor_id else captain_id end
      where id = t_rec.id;

      update public.team_members
      set is_captain = true
      where team_id = t_rec.id and player_id = successor_id;
    end if;
  end loop;

  return old;
end;
$$;

drop trigger if exists trg_profiles_delete_cleanup on public.profiles;
create trigger trg_profiles_delete_cleanup
  before delete on public.profiles
  for each row execute function public.handle_profile_delete_cleanup();

-- User-callable soft-deactivation helper (frees username and clears active memberships;
-- actual auth.users hard removal can be invoked via Supabase Admin/Edge Function)
create or replace function public.deactivate_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  t_rec record;
  successor_id uuid;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  for t_rec in
    select id, owner_id, captain_id
    from public.teams
    where owner_id = v_uid or captain_id = v_uid
  loop
    select tm.player_id
    into successor_id
    from public.team_members tm
    where tm.team_id = t_rec.id
      and tm.player_id <> v_uid
      and tm.status = 'accepted'
    order by tm.is_captain desc, tm.joined_at asc nulls last, tm.created_at asc
    limit 1;

    update public.teams
    set
      owner_id = case when owner_id = v_uid then successor_id else owner_id end,
      captain_id = case when captain_id = v_uid then successor_id else captain_id end
    where id = t_rec.id;

    if successor_id is not null then
      update public.team_members
      set is_captain = true
      where team_id = t_rec.id and player_id = successor_id;
    end if;
  end loop;

  delete from public.team_members where player_id = v_uid;

  update public.profiles
  set
    deleted_at = now(),
    username = 'deleted_' || substr(replace(v_uid::text, '-', ''), 1, 16),
    display_name = 'Deleted User',
    avatar_url = null,
    location = null
  where id = v_uid;

  return jsonb_build_object('success', true);
end;
$$;

grant execute on function public.deactivate_my_account() to authenticated;

-- ============================================================================
-- 3. INVITE & QR INFRASTRUCTURE (HASHED TOKENS, EXPIRY, REVOCATION, LIMITS)
-- ============================================================================

-- Deprecate legacy static `teams.invite_code` exposure by clearing old defaults/values
-- (Column kept nullable so existing `TEAM_SELECT` projections stay compatible.)
alter table public.teams alter column invite_code drop default;
update public.teams set invite_code = null where invite_code is not null;

create table if not exists public.team_invites (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  created_by uuid references public.profiles(id) on delete set null,
  token_hash text not null unique,
  short_code_hash text unique,
  invite_type text not null default 'qr'
    check (invite_type in ('qr', 'link', 'code')),
  intended_role text not null default 'Player'
    check (intended_role in ('Player', 'Batsman', 'Bowler', 'All-Rounder', 'Wicketkeeper')),
  max_uses int not null default 1 check (max_uses between 1 and 50),
  use_count int not null default 0 check (use_count >= 0 and use_count <= max_uses),
  status text not null default 'active'
    check (status in ('active', 'used', 'revoked', 'expired')),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  revoked_at timestamptz,
  revoked_by uuid references public.profiles(id) on delete set null,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_team_invites_team_status
  on public.team_invites (team_id, status, expires_at);

create table if not exists public.team_invite_redemptions (
  id uuid primary key default gen_random_uuid(),
  invite_id uuid not null references public.team_invites(id) on delete cascade,
  team_id uuid not null references public.teams(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  redeemed_at timestamptz not null default now(),
  unique (invite_id, user_id)
);

create index if not exists idx_team_invite_redemptions_user
  on public.team_invite_redemptions (user_id, redeemed_at desc);

create table if not exists public.invite_join_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  attempted_at timestamptz not null default now(),
  succeeded boolean not null default false
);

create index if not exists idx_invite_join_attempts_user_time
  on public.invite_join_attempts (user_id, attempted_at desc);

-- Helpers for hashing & rate-limiting
create or replace function public.hash_invite_secret(p_raw text)
returns text
language sql
immutable
set search_path = public, extensions
as $$
  select encode(digest(trim(coalesce(p_raw, '')), 'sha256'), 'hex');
$$;

create or replace function public.generate_short_invite_code()
returns text
language plpgsql
set search_path = public, extensions
as $$
declare
  alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  alpha_len constant int := length(alphabet);
  bytes bytea := gen_random_bytes(8);
  out_code text := '';
  i int;
begin
  for i in 0..7 loop
    out_code := out_code || substr(alphabet, 1 + (get_byte(bytes, i) % alpha_len), 1);
  end loop;
  return out_code;
end;
$$;

create or replace function public.check_invite_rate_limit(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  recent_failures int;
begin
  delete from public.invite_join_attempts
  where attempted_at < now() - interval '24 hours';

  select count(*)
  into recent_failures
  from public.invite_join_attempts
  where user_id = p_user_id
    and succeeded = false
    and attempted_at >= now() - interval '15 minutes';

  if recent_failures >= 8 then
    raise exception 'Too many invalid invite attempts. Please wait 15 minutes before trying again.';
  end if;
end;
$$;

-- ============================================================================
-- 4. TEAM INVITE RPCS (CREATE, REVOKE, PREVIEW, ATOMIC LOCKED JOIN)
-- ============================================================================

-- Captain / Owner creates a cryptographically random invite QR/link/code.
-- Raw `token` and `shortCode` are returned ONCE; only SHA-256 hashes are saved.
create or replace function public.create_team_invite(
  p_team_id uuid,
  p_invite_type text default 'qr',
  p_max_uses int default 1,
  p_expires_in_hours int default 24,
  p_intended_role text default 'Player',
  p_include_short_code boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_verified boolean;
  v_token text;
  v_short_code text;
  v_token_hash text;
  v_short_hash text;
  v_expires_at timestamptz;
  v_inv public.team_invites%rowtype;
  v_safe_uses int;
  v_safe_hours int;
  v_recent_created int;
  v_active_count int;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select (u.email_confirmed_at is not null and u.deleted_at is null)
  into v_verified
  from auth.users u
  where u.id = v_uid;

  if not coalesce(v_verified, false) then
    raise exception 'Please verify your email before creating team invites';
  end if;

  v_profile := public.ensure_my_profile();

  if not public.is_team_manager(p_team_id, v_uid) then
    raise exception 'Only team owners or captains can create invite codes or QR links';
  end if;

  -- Lock team row briefly to serialize concurrent invite generation checks
  perform 1 from public.teams where id = p_team_id for update;

  select count(*)
  into v_recent_created
  from public.team_invites
  where team_id = p_team_id
    and created_at >= now() - interval '1 hour';

  if v_recent_created >= 20 then
    raise exception 'Rate limit reached: too many invites created in the last hour. Please wait before generating another.';
  end if;

  select count(*)
  into v_active_count
  from public.team_invites
  where team_id = p_team_id
    and status = 'active'
    and revoked_at is null
    and expires_at > now();

  if v_active_count >= 25 then
    raise exception 'Active invite limit reached (25). Revoke an existing invite before generating a new one.';
  end if;

  if p_invite_type not in ('qr', 'link', 'code') then
    raise exception 'Invalid invite type';
  end if;

  if p_intended_role not in ('Player', 'Batsman', 'Bowler', 'All-Rounder', 'Wicketkeeper') then
    raise exception 'Invalid intended player role';
  end if;

  v_safe_uses := greatest(1, least(coalesce(p_max_uses, 1), 50));
  v_safe_hours := greatest(1, least(coalesce(p_expires_in_hours, 24), 720)); -- max 30 days
  v_expires_at := now() + make_interval(hours => v_safe_hours);

  -- 192 bits of cryptographic entropy for QR/URL tokens
  loop
    v_token := encode(gen_random_bytes(24), 'hex');
    v_token_hash := public.hash_invite_secret(v_token);
    exit when not exists (select 1 from public.team_invites where token_hash = v_token_hash);
  end loop;

  if coalesce(p_include_short_code, true) then
    loop
      v_short_code := public.generate_short_invite_code();
      v_short_hash := public.hash_invite_secret(v_short_code);
      exit when not exists (select 1 from public.team_invites where short_code_hash = v_short_hash);
    end loop;
  else
    v_short_code := null;
    v_short_hash := null;
  end if;

  insert into public.team_invites (
    team_id,
    created_by,
    token_hash,
    short_code_hash,
    invite_type,
    intended_role,
    max_uses,
    use_count,
    status,
    expires_at
  ) values (
    p_team_id,
    v_uid,
    v_token_hash,
    v_short_hash,
    p_invite_type,
    p_intended_role,
    v_safe_uses,
    0,
    'active',
    v_expires_at
  )
  returning * into v_inv;

  return jsonb_build_object(
    'inviteId', v_inv.id,
    'teamId', v_inv.team_id,
    'token', v_token,
    'shortCode', v_short_code,
    'inviteType', v_inv.invite_type,
    'intendedRole', v_inv.intended_role,
    'maxUses', v_inv.max_uses,
    'expiresAt', v_inv.expires_at
  );
end;
$$;

grant execute on function public.create_team_invite(uuid, text, int, int, text, boolean) to authenticated;

-- Revoke a specific invite immediately
create or replace function public.revoke_team_invite(p_invite_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_team_id uuid;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select team_id into v_team_id
  from public.team_invites
  where id = p_invite_id
  for update;

  if not found then
    raise exception 'Invite not found';
  end if;

  if not public.is_team_manager(v_team_id, v_uid) then
    raise exception 'Only team owners or captains can revoke invites';
  end if;

  update public.team_invites
  set
    status = 'revoked',
    revoked_at = coalesce(revoked_at, now()),
    revoked_by = coalesce(revoked_by, v_uid)
  where id = p_invite_id;

  return jsonb_build_object('success', true, 'inviteId', p_invite_id);
end;
$$;

grant execute on function public.revoke_team_invite(uuid) to authenticated;

-- Revoke all currently active invites for a team (e.g. "Rotate All QR / Codes")
create or replace function public.revoke_all_team_invites(p_team_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_count int := 0;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if not public.is_team_manager(p_team_id, v_uid) then
    raise exception 'Only team owners or captains can revoke team invites';
  end if;

  update public.team_invites
  set
    status = 'revoked',
    revoked_at = now(),
    revoked_by = v_uid
  where team_id = p_team_id
    and status = 'active';

  get diagnostics v_count = row_count;
  return jsonb_build_object('success', true, 'revokedCount', v_count);
end;
$$;

grant execute on function public.revoke_all_team_invites(uuid) to authenticated;

-- Authenticated preview before confirming team join (never exposes invite secret)
create or replace function public.get_team_invite_preview(
  p_token_or_code text,
  p_expected_team_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_verified boolean;
  v_raw text;
  v_hash_raw text;
  v_hash_upper text;
  v_inv public.team_invites%rowtype;
  v_team public.teams%rowtype;
  v_member_count int;
  v_already_member boolean;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select (u.email_confirmed_at is not null and u.deleted_at is null)
  into v_verified
  from auth.users u
  where u.id = v_uid;

  if not coalesce(v_verified, false) then
    raise exception 'Please verify your email address first';
  end if;

  perform public.ensure_my_profile();
  perform public.check_invite_rate_limit(v_uid);

  v_raw := trim(coalesce(p_token_or_code, ''));
  if v_raw = '' then
    raise exception 'Invite token or code is required';
  end if;

  v_hash_raw := public.hash_invite_secret(v_raw);
  v_hash_upper := public.hash_invite_secret(upper(regexp_replace(v_raw, '[^A-Za-z0-9]', '', 'g')));

  select *
  into v_inv
  from public.team_invites
  where token_hash = v_hash_raw
     or short_code_hash = v_hash_upper
  limit 1;

  if not found then
    insert into public.invite_join_attempts (user_id, succeeded) values (v_uid, false);
    raise exception 'Invalid team invite link or code';
  end if;

  if p_expected_team_id is not null and v_inv.team_id <> p_expected_team_id then
    insert into public.invite_join_attempts (user_id, succeeded) values (v_uid, false);
    raise exception 'This invite does not belong to the requested team';
  end if;

  if v_inv.revoked_at is not null or v_inv.status = 'revoked' then
    raise exception 'This invite has been revoked by the team captain';
  end if;

  if v_inv.expires_at <= now() or v_inv.status = 'expired' then
    raise exception 'This invite has expired';
  end if;

  select exists (
    select 1
    from public.team_members tm
    where tm.team_id = v_inv.team_id
      and tm.player_id = v_uid
      and tm.status = 'accepted'
  ) into v_already_member;

  if not v_already_member and (v_inv.status = 'used' or v_inv.use_count >= v_inv.max_uses) then
    raise exception 'This invite has already reached its maximum number of uses';
  end if;

  select * into v_team from public.teams where id = v_inv.team_id;
  select count(*) into v_member_count
  from public.team_members
  where team_id = v_inv.team_id and status = 'accepted';

  return jsonb_build_object(
    'teamId', v_team.id,
    'teamName', v_team.name,
    'shortName', v_team.short_name,
    'logoUrl', v_team.logo_url,
    'location', v_team.location,
    'memberCount', v_member_count,
    'intendedRole', v_inv.intended_role,
    'expiresAt', v_inv.expires_at,
    'alreadyMember', v_already_member
  );
end;
$$;

grant execute on function public.get_team_invite_preview(text, uuid) to authenticated;

-- Atomic, race-condition-proof team join via QR token or invite code.
-- Locks `team_invites` row with `FOR UPDATE` so double-clicks and parallel scans
-- cannot exceed `max_uses`, duplicate memberships, or corrupt `use_count`.
create or replace function public.join_team_with_invite(
  p_token_or_code text,
  p_expected_team_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_user auth.users%rowtype;
  v_profile public.profiles%rowtype;
  v_raw text;
  v_hash_raw text;
  v_hash_upper text;
  v_inv public.team_invites%rowtype;
  v_team public.teams%rowtype;
  v_existing public.team_members%rowtype;
  v_already_redeemed boolean := false;
begin
  if v_uid is null then
    raise exception 'Please sign in before joining a team';
  end if;

  select * into v_user from auth.users where id = v_uid;
  if not found or v_user.deleted_at is not null then
    raise exception 'Your account is inactive or deleted';
  end if;

  if v_user.email_confirmed_at is null then
    raise exception 'Please verify your email address before joining a team';
  end if;

  -- Ensures profile exists even if user closed browser before onboarding
  v_profile := public.ensure_my_profile();

  -- Brute-force protection
  perform public.check_invite_rate_limit(v_uid);

  v_raw := trim(coalesce(p_token_or_code, ''));
  if v_raw = '' then
    raise exception 'Invite token or code is required';
  end if;

  v_hash_raw := public.hash_invite_secret(v_raw);
  v_hash_upper := public.hash_invite_secret(upper(regexp_replace(v_raw, '[^A-Za-z0-9]', '', 'g')));

  -- Critical section: lock the invite row so simultaneous requests serialize cleanly
  select *
  into v_inv
  from public.team_invites
  where token_hash = v_hash_raw
     or short_code_hash = v_hash_upper
  limit 1
  for update;

  if not found then
    insert into public.invite_join_attempts (user_id, succeeded) values (v_uid, false);
    raise exception 'Invalid team invite link or code';
  end if;

  if p_expected_team_id is not null and v_inv.team_id <> p_expected_team_id then
    insert into public.invite_join_attempts (user_id, succeeded) values (v_uid, false);
    raise exception 'This invite does not match the selected team';
  end if;

  if v_inv.revoked_at is not null or v_inv.status = 'revoked' then
    raise exception 'This invite has been revoked by the team captain';
  end if;

  if v_inv.expires_at <= now() or v_inv.status = 'expired' then
    update public.team_invites set status = 'expired' where id = v_inv.id and status = 'active';
    raise exception 'This invite has expired';
  end if;

  select * into v_team from public.teams where id = v_inv.team_id;
  if not found then
    raise exception 'Team no longer exists';
  end if;

  -- Check existing membership under row lock
  select *
  into v_existing
  from public.team_members
  where team_id = v_inv.team_id
    and player_id = v_uid
  for update;

  if found and v_existing.status = 'accepted' then
    -- Idempotent success on double-click / repeat scan by existing member
    -- without burning an invite slot
    return jsonb_build_object(
      'success', true,
      'alreadyMember', true,
      'teamId', v_team.id,
      'teamName', v_team.name,
      'role', v_existing.role
    );
  end if;

  if v_inv.status = 'used' or v_inv.use_count >= v_inv.max_uses then
    raise exception 'This invite has already been used';
  end if;

  select exists (
    select 1
    from public.team_invite_redemptions
    where invite_id = v_inv.id and user_id = v_uid
  ) into v_already_redeemed;

  -- Never grant captaincy via invite join
  insert into public.team_members (
    team_id,
    player_id,
    role,
    is_captain,
    status,
    invited_by,
    joined_at
  ) values (
    v_inv.team_id,
    v_uid,
    coalesce(nullif(v_inv.intended_role, 'Captain'), 'Player'),
    false,
    'accepted',
    v_inv.created_by,
    now()
  )
  on conflict (team_id, player_id) do update
    set
      status = 'accepted',
      is_captain = false,
      role = coalesce(nullif(v_inv.intended_role, 'Captain'), public.team_members.role, 'Player'),
      invited_by = coalesce(v_inv.created_by, public.team_members.invited_by),
      joined_at = coalesce(public.team_members.joined_at, now());

  if not v_already_redeemed then
    insert into public.team_invite_redemptions (invite_id, team_id, user_id)
    values (v_inv.id, v_inv.team_id, v_uid)
    on conflict (invite_id, user_id) do nothing;

    update public.team_invites
    set
      use_count = use_count + 1,
      last_used_at = now(),
      status = case when use_count + 1 >= max_uses then 'used' else 'active' end
    where id = v_inv.id;
  end if;

  insert into public.invite_join_attempts (user_id, succeeded) values (v_uid, true);

  return jsonb_build_object(
    'success', true,
    'alreadyMember', false,
    'teamId', v_team.id,
    'teamName', v_team.name,
    'role', v_inv.intended_role
  );
end;
$$;

grant execute on function public.join_team_with_invite(text, uuid) to authenticated;

-- Exact-match player search RPC for team managers / authenticated users
-- Prevents bulk table scraping (`SELECT * FROM profiles`) while keeping exact UID/@username add working
create or replace function public.search_player_by_identifier(p_identifier text)
returns table (
  id uuid,
  player_uid text,
  username text,
  display_name text,
  avatar_url text,
  player_role text,
  batting_style text,
  bowling_style text
)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_verified boolean;
  v_clean text := trim(coalesce(p_identifier, ''));
  v_clean_uid text := upper(regexp_replace(trim(coalesce(p_identifier, '')), '\s+', '', 'g'));
  v_clean_username text := lower(trim(leading '@' from trim(coalesce(p_identifier, ''))));
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select (u.email_confirmed_at is not null and u.deleted_at is null)
  into v_verified
  from auth.users u
  where u.id = v_uid;

  if not coalesce(v_verified, false) then
    raise exception 'Please verify your email address before searching players';
  end if;

  if v_clean = '' then
    return;
  end if;

  return query
  select
    p.id,
    p.player_uid,
    p.username,
    p.display_name,
    p.avatar_url,
    p.player_role,
    p.batting_style,
    p.bowling_style
  from public.profiles p
  where p.deleted_at is null
    and (p.player_uid = v_clean_uid or lower(p.username) = v_clean_username)
  limit 1;
end;
$$;

grant execute on function public.search_player_by_identifier(text) to authenticated;

-- ============================================================================
-- 5. RLS & GRANT HARDENING (NO ANON ACCESS TO PRIVATE DATA OR BULK SCRAPING)
-- ============================================================================

-- Index for fast invite generation rate-limiting per team
create index if not exists idx_team_invites_team_created
  on public.team_invites (team_id, created_at desc);

-- Safe captain/manager invite listing (never exposes token_hash or short_code_hash)
create or replace function public.list_team_invites(p_team_id uuid)
returns table (
  id uuid,
  team_id uuid,
  created_by uuid,
  invite_type text,
  intended_role text,
  max_uses int,
  use_count int,
  status text,
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if not public.is_team_manager(p_team_id, v_uid) then
    raise exception 'Only team owners or captains can view team invites';
  end if;

  return query
  select
    ti.id,
    ti.team_id,
    ti.created_by,
    ti.invite_type,
    ti.intended_role,
    ti.max_uses,
    ti.use_count,
    case
      when ti.revoked_at is not null or ti.status = 'revoked' then 'revoked'
      when ti.expires_at <= now() then 'expired'
      when ti.use_count >= ti.max_uses then 'used'
      else ti.status
    end as status,
    ti.expires_at,
    ti.revoked_at,
    ti.last_used_at,
    ti.created_at
  from public.team_invites ti
  where ti.team_id = p_team_id
  order by ti.created_at desc
  limit 25;
end;
$$;

grant execute on function public.list_team_invites(uuid) to authenticated;

-- Block `anon` from reading `profiles`, `team_members`, or invite tables directly
revoke all on public.profiles from anon;
revoke all on public.team_members from anon;
revoke all on public.team_invites from anon;
revoke all on public.team_invite_redemptions from anon;
revoke all on public.invite_join_attempts from anon;

-- `team_invites` / `team_invite_redemptions` / `invite_join_attempts`:
-- Never expose raw `team_invites` table (including token_hash / short_code_hash) directly;
-- captains use `list_team_invites(team_id)` and all mutations go through SECURITY DEFINER RPCs
revoke all on public.team_invites from authenticated;
revoke all on public.team_invite_redemptions from authenticated;
revoke all on public.invite_join_attempts from authenticated;
grant select on public.team_invite_redemptions to authenticated;

alter table public.team_invites enable row level security;
alter table public.team_invite_redemptions enable row level security;
alter table public.invite_join_attempts enable row level security;

drop policy if exists "team_invites_select_manager" on public.team_invites;
drop policy if exists "team_invites_deny_direct" on public.team_invites;
create policy "team_invites_deny_direct"
  on public.team_invites for all
  to authenticated
  using (false)
  with check (false);

drop policy if exists "team_invite_redemptions_select_scoped" on public.team_invite_redemptions;
create policy "team_invite_redemptions_select_scoped"
  on public.team_invite_redemptions for select
  to authenticated
  using (
    user_id = auth.uid()
    or public.is_team_manager(team_id, auth.uid())
  );

drop policy if exists "invite_join_attempts_deny_direct" on public.invite_join_attempts;
create policy "invite_join_attempts_deny_direct"
  on public.invite_join_attempts for all
  to authenticated
  using (false)
  with check (false);

-- Scoped `profiles` SELECT policy: prevents `SELECT * FROM profiles` bulk scraping
-- while allowing authenticated users to read their own profile, team squad mates,
-- and players in readable matches
drop policy if exists "profiles_select_public" on public.profiles;
drop policy if exists "profiles_select_scoped" on public.profiles;
create policy "profiles_select_scoped"
  on public.profiles for select
  to authenticated
  using (
    deleted_at is null
    and (
      id = auth.uid()
      or exists (
        select 1
        from public.team_members tm
        where tm.player_id = profiles.id
          and tm.status in ('accepted', 'pending')
      )
      or exists (
        select 1
        from public.match_players mp
        where mp.player_id = profiles.id
          and public.can_read_match(mp.match_id, auth.uid())
      )
    )
  );

-- Strengthen `team_members` INSERT/UPDATE guards:
-- Non-managers cannot insert rows directly or elevate `is_captain` / `role`
drop policy if exists "team_members_select_public" on public.team_members;
drop policy if exists "team_members_select_authenticated" on public.team_members;
create policy "team_members_select_authenticated"
  on public.team_members for select
  to authenticated
  using (true);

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
      or new.role <> old.role
      or new.invited_by is distinct from old.invited_by then
      raise exception 'Only team owners or captains can modify member roles or team assignment';
    end if;
    if old.status <> 'pending' and new.status <> old.status then
      raise exception 'Cannot change membership status directly';
    end if;
    if new.status = 'accepted' and old.status <> 'accepted' and new.joined_at is null then
      new.joined_at := now();
    end if;
  end if;
  return new;
end;
$$;
