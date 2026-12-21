-- =====================================================================
-- ServTek database for Supabase.
-- Run this whole file once in Supabase: SQL Editor → New query → paste → Run.
-- Safe to run again after updates (it only adds or replaces things).
--
-- Security model: every table has row-level security ON and NO policies,
-- so the public (anon) key cannot read or write tables directly. Devices only
-- call the st_* functions below, which check the staff session token and role.
-- All timestamps come from the database clock (now()), never from a device.
-- No guest names or guest data are stored anywhere.
-- =====================================================================

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------- tables ----------
create table if not exists st_settings (
  key   text primary key,
  value jsonb not null
);
insert into st_settings (key, value) values ('overdue_minutes', '3'), ('session_hours', '16')
  on conflict (key) do nothing;

create table if not exists st_staff (
  id           bigint generated always as identity primary key,
  username     text not null,
  display_name text not null,
  role         text not null check (role in ('busser','runner','host','bartender','manager')),
  pin_hash     text not null,
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);
create unique index if not exists st_staff_username on st_staff (lower(username));

create table if not exists st_sessions (
  token      text primary key,
  staff_id   bigint not null references st_staff(id),
  side       text,                               -- bar side for bartender iPads
  created_at timestamptz not null default now(),
  last_seen  timestamptz not null default now(), -- updated by each device check-in (presence)
  expires_at timestamptz not null,
  ended_at   timestamptz
);
create index if not exists st_sessions_staff on st_sessions (staff_id);

create table if not exists st_login_failures (
  id         bigint generated always as identity primary key,
  username   text not null,
  failed_at  timestamptz not null default now()
);
create index if not exists st_login_failures_name on st_login_failures (lower(username), failed_at);

create table if not exists st_requests (
  id              bigint generated always as identity primary key,
  created_at      timestamptz not null default now(),
  section         text not null,
  side            text not null,
  side_overridden boolean not null default false,
  item_type       text not null check (item_type in ('drink','food','napkins','utensils','check','other')),
  item_text       text not null,
  transcript_raw  text,
  created_by      bigint not null references st_staff(id),
  dispatched_at   timestamptz,
  dispatched_by   bigint references st_staff(id),
  completed_at    timestamptz,
  completed_by    bigint references st_staff(id),
  escalated_at    timestamptz,
  cancelled_at    timestamptz,
  cancelled_by    bigint references st_staff(id),
  status          text not null default 'open' check (status in ('open','dispatched','done','escalated','cancelled')),
  client_key      text unique
);
create index if not exists st_requests_status  on st_requests (status);
create index if not exists st_requests_created on st_requests (created_at);

-- Optional "Server visited in 5 min?" — one answer per request, not used for dispatch.
create table if not exists st_visit_checks (
  request_id  bigint primary key references st_requests(id),
  answer      text not null check (answer in ('yes','no','10+')),
  recorded_by bigint not null references st_staff(id),
  recorded_at timestamptz not null default now()
);

-- Manager-entered Toast drink counts (no Toast API in v1). side/hour_block '*' = total.
create table if not exists st_toast_counts (
  night       date not null,
  side        text not null,
  hour_block  text not null,
  drink_count integer not null check (drink_count >= 0),
  entered_by  bigint not null references st_staff(id),
  entered_at  timestamptz not null default now(),
  primary key (night, side, hour_block)
);

alter table st_settings       enable row level security;
alter table st_staff          enable row level security;
alter table st_sessions       enable row level security;
alter table st_login_failures enable row level security;
alter table st_requests       enable row level security;
alter table st_visit_checks   enable row level security;
alter table st_toast_counts   enable row level security;
-- (No policies on purpose: direct table access from devices is denied.)

-- ---------- internal helpers (not callable from devices) ----------
create or replace function st_err(code text, msg text) returns void
language plpgsql as $$ begin raise exception using errcode = 'P0001', message = msg, hint = code; end $$;

create or replace function st_setting_int(k text, dflt int) returns int
language sql stable as $$ select coalesce((select (value #>> '{}')::int from st_settings where key = k), dflt) $$;

-- Returns the session's staff member, or raises ST401 / ST403.
create or replace function st_auth(p_token text, p_roles text[] default null)
returns table (staff_id bigint, username text, display_name text, role text, side text)
language plpgsql security definer set search_path = public, extensions as $$
declare r record;
begin
  select s.id as staff_id, s.username, s.display_name, s.role, ss.side into r
  from st_sessions ss join st_staff s on s.id = ss.staff_id
  where ss.token = p_token and ss.ended_at is null and ss.expires_at > now() and s.active;
  if not found then perform st_err('ST401', 'Not logged in'); end if;
  if p_roles is not null and not (r.role = any (p_roles)) then perform st_err('ST403', 'Not allowed for your role'); end if;
  return query select r.staff_id, r.username, r.display_name, r.role, r.side;
end $$;

create or replace function st_request_json(r st_requests) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(r) - 'client_key' || jsonb_build_object(
    'created_by_name', (select display_name from st_staff where id = r.created_by));
$$;

-- Escalate open requests past the overdue threshold with no DISPATCH or DONE.
create or replace function st_sweep() returns void
language sql security definer set search_path = public as $$
  update st_requests set status = 'escalated', escalated_at = now()
  where status = 'open' and created_at <= now() - make_interval(mins => st_setting_int('overdue_minutes', 3));
$$;

-- Sides with a bartender iPad checked in within the last 20 seconds.
create or replace function st_staffed_sides() returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct ss.side), '{}') from st_sessions ss join st_staff s on s.id = ss.staff_id
  where s.role = 'bartender' and ss.side is not null and ss.ended_at is null
    and ss.expires_at > now() and ss.last_seen > now() - interval '20 seconds';
$$;

-- ---------- login ----------
-- Returns {token, user} on success, or {error, message} for a wrong name/PIN.
create or replace function st_login(p_username text, p_pin text, p_side text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare s st_staff; tok text; hrs int := st_setting_int('session_hours', 16);
begin
  if (select count(*) from st_login_failures where lower(username) = lower(trim(p_username))
        and failed_at > now() - interval '10 minutes') >= 10 then
    perform st_err('ST429', 'Too many wrong PINs. Wait 10 minutes or ask a manager.');
  end if;
  select * into s from st_staff where lower(username) = lower(trim(p_username)) and active;
  if not found or s.pin_hash <> crypt(coalesce(p_pin, ''), s.pin_hash) then
    -- Returned, not raised: raising would roll back this failure record and the lockout would never trigger.
    insert into st_login_failures (username) values (lower(trim(coalesce(p_username, ''))));
    return jsonb_build_object('error', 'ST401', 'message', 'Wrong name or PIN');
  end if;
  if s.role = 'bartender' and coalesce(p_side, '') = '' then
    perform st_err('ST_SIDE', 'Pick the bar side for this iPad');
  end if;
  delete from st_login_failures where lower(username) = lower(s.username);
  tok := encode(gen_random_bytes(32), 'hex');
  insert into st_sessions (token, staff_id, side, expires_at)
    values (tok, s.id, case when s.role = 'bartender' then left(p_side, 40) end, now() + make_interval(hours => hrs));
  return jsonb_build_object('token', tok, 'user', jsonb_build_object(
    'id', s.id, 'username', s.username, 'display_name', s.display_name, 'role', s.role,
    'side', case when s.role = 'bartender' then left(p_side, 40) end));
end $$;

create or replace function st_logout(p_token text) returns void
language sql security definer set search_path = public as $$
  update st_sessions set ended_at = now() where token = p_token and ended_at is null;
$$;

create or replace function st_me(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token);
  return jsonb_build_object('id', a.staff_id, 'username', a.username, 'display_name', a.display_name, 'role', a.role, 'side', a.side);
end $$;

-- ---------- live queue (also the device check-in / heartbeat) ----------
-- Returns the same "snapshot" each screen renders, scoped to the caller's role.
create or replace function st_queue(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; staffed text[]; reqs jsonb; covering text[] := '{}'; all_sides text[];
begin
  select * into a from st_auth(p_token);
  update st_sessions set last_seen = now() where token = p_token;
  perform st_sweep();
  staffed := st_staffed_sides();
  select coalesce(jsonb_agg(st_request_json(r) || jsonb_build_object(
           'overdue', now() - r.created_at > make_interval(mins => st_setting_int('overdue_minutes', 3)))
           order by r.created_at, r.id), '[]')
    into reqs
  from st_requests r where r.status in ('open', 'escalated', 'dispatched');

  if a.role = 'bartender' then
    -- Sides seen on active requests or logged-in iPads; a side with no bartender is covered here.
    select coalesce(array_agg(distinct x), '{}') into all_sides from (
      select side as x from st_requests where status in ('open','escalated','dispatched')
      union select unnest(staffed)) q;
    select coalesce(array_agg(x), '{}') into covering from unnest(all_sides) x where x <> a.side and not (x = any (staffed));
    select coalesce(jsonb_agg(e || jsonb_build_object('covering', e->>'side' <> a.side)), '[]') into reqs
      from jsonb_array_elements(reqs) e where e->>'side' = a.side or e->>'side' = any (covering);
  elsif a.role in ('busser', 'runner') then
    select coalesce(jsonb_agg(e), '[]') into reqs from jsonb_array_elements(reqs) e where (e->>'created_by')::bigint = a.staff_id;
  end if;

  return jsonb_build_object('type', 'snapshot', 'server_now', now(), 'requests', reqs,
    'staffed_sides', to_jsonb(staffed), 'side', a.side, 'covering_sides', to_jsonb(covering),
    'overdue_minutes', st_setting_int('overdue_minutes', 3));
end $$;

-- ---------- request actions ----------
create or replace function st_create_request(p_token text, p_section text, p_side text, p_auto_side text,
  p_item_type text, p_item_text text, p_transcript_raw text default null, p_client_key text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a record; r st_requests; txt text := left(trim(coalesce(p_item_text, '')), 200);
begin
  select * into a from st_auth(p_token, array['busser','runner','manager']);
  if coalesce(trim(p_section), '') = '' or length(p_section) > 40 then perform st_err('ST400', 'Unknown section'); end if;
  if coalesce(trim(p_side), '') = '' or length(p_side) > 40 then perform st_err('ST400', 'Unknown side'); end if;
  if txt = '' then perform st_err('ST400', 'Item text is empty'); end if;
  if p_client_key is not null then
    select * into r from st_requests where client_key = left(p_client_key, 64);
    if found then return jsonb_build_object('request', st_request_json(r), 'duplicate', true); end if;
  end if;
  insert into st_requests (section, side, side_overridden, item_type, item_text, transcript_raw, created_by, client_key)
    values (p_section, p_side, p_side is distinct from p_auto_side, p_item_type, txt, left(p_transcript_raw, 1000), a.staff_id, left(p_client_key, 64))
    returning * into r;
  return jsonb_build_object('request', st_request_json(r), 'duplicate', false, 'undo_ms', 10000);
exception when check_violation then
  perform st_err('ST400', 'Unknown item type'); return null;
end $$;

create or replace function st_active_request(p_id bigint) returns st_requests
language plpgsql security definer set search_path = public as $$
declare r st_requests;
begin
  select * into r from st_requests where id = p_id for update;
  if not found then perform st_err('ST404', 'Request not found'); end if;
  if r.status not in ('open','escalated','dispatched') then perform st_err('ST409', 'Request is already ' || r.status); end if;
  return r;
end $$;

create or replace function st_complete(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; r st_requests;
begin
  select * into a from st_auth(p_token, array['bartender','manager']);
  r := st_active_request(p_id);
  if a.role = 'bartender' and r.side <> a.side and r.side = any (st_staffed_sides()) then
    perform st_err('ST403', 'Request belongs to another side');
  end if;
  update st_requests set status = 'done', completed_at = now(), completed_by = a.staff_id where id = p_id returning * into r;
  return jsonb_build_object('request', st_request_json(r));
end $$;

create or replace function st_dispatch(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; r st_requests;
begin
  select * into a from st_auth(p_token, array['host','manager']);
  r := st_active_request(p_id);
  if r.dispatched_at is null then
    update st_requests set status = 'dispatched', dispatched_at = now(), dispatched_by = a.staff_id where id = p_id returning * into r;
  end if;
  return jsonb_build_object('request', st_request_json(r));
end $$;

-- Undo a mistaken one-tap send: sender only, within 10 seconds, before dispatch. Managers any time.
create or replace function st_cancel(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; r st_requests;
begin
  select * into a from st_auth(p_token, array['busser','runner','manager']);
  r := st_active_request(p_id);
  if a.role <> 'manager' then
    if r.created_by <> a.staff_id then perform st_err('ST403', 'Only the sender can undo'); end if;
    if now() - r.created_at > interval '10 seconds' then perform st_err('ST409', 'Too late to undo'); end if;
    if r.dispatched_at is not null then perform st_err('ST409', 'Already dispatched'); end if;
  end if;
  update st_requests set status = 'cancelled', cancelled_at = now(), cancelled_by = a.staff_id where id = p_id returning * into r;
  return jsonb_build_object('request', st_request_json(r));
end $$;

create or replace function st_set_visit_check(p_token text, p_id bigint, p_answer text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token, array['host','manager']);
  if not exists (select 1 from st_requests where id = p_id) then perform st_err('ST404', 'Request not found'); end if;
  if p_answer is null then
    delete from st_visit_checks where request_id = p_id;
  elsif p_answer in ('yes','no','10+') then
    insert into st_visit_checks (request_id, answer, recorded_by) values (p_id, p_answer, a.staff_id)
      on conflict (request_id) do update set answer = excluded.answer, recorded_by = excluded.recorded_by, recorded_at = now();
  else perform st_err('ST400', 'Answer must be yes, no or 10+'); end if;
  return jsonb_build_object('ok', true, 'answer', p_answer);
end $$;

-- ---------- manager ----------
-- All requests created in a UTC time range (the app picks the range for a night).
create or replace function st_requests_between(p_token text, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform st_auth(p_token, array['manager']);
  if p_to - p_from > interval '4 days' then perform st_err('ST400', 'Range too large'); end if;
  return (select coalesce(jsonb_agg(st_request_json(r) || jsonb_build_object(
      'created_by_role', (select role from st_staff where id = r.created_by),
      'dispatched_by_name', (select display_name from st_staff where id = r.dispatched_by),
      'completed_by_name', (select display_name from st_staff where id = r.completed_by),
      'visit_check', (select answer from st_visit_checks v where v.request_id = r.id))
    order by r.created_at, r.id), '[]')
    from st_requests r where r.created_at >= p_from and r.created_at < p_to);
end $$;

create or replace function st_toast_counts(p_token text, p_night date) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform st_auth(p_token, array['manager']);
  return (select coalesce(jsonb_agg(jsonb_build_object('side', side, 'hour_block', hour_block, 'drink_count', drink_count)), '[]')
          from st_toast_counts where night = p_night);
end $$;

create or replace function st_set_toast_count(p_token text, p_night date, p_side text, p_hour_block text, p_count int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token, array['manager']);
  if coalesce(p_side, '') = '' or coalesce(p_hour_block, '') = '' then perform st_err('ST400', 'Side and hour block are required'); end if;
  if p_count is null then
    delete from st_toast_counts where night = p_night and side = p_side and hour_block = p_hour_block;
  elsif p_count < 0 or p_count > 100000 then perform st_err('ST400', 'Count must be a whole number, 0 or more');
  else
    insert into st_toast_counts (night, side, hour_block, drink_count, entered_by) values (p_night, p_side, p_hour_block, p_count, a.staff_id)
      on conflict (night, side, hour_block) do update set drink_count = excluded.drink_count, entered_by = excluded.entered_by, entered_at = now();
  end if;
  return st_toast_counts(p_token, p_night);
end $$;

-- ---------- staff management (manager) ----------
create or replace function st_staff_list(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform st_auth(p_token, array['manager']);
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'username', username, 'display_name', display_name,
            'role', role, 'active', active) order by active desc, role, lower(display_name)), '[]') from st_staff);
end $$;

-- Add a person (p_id null) or update one. p_pin null = keep the current PIN.
create or replace function st_staff_save(p_token text, p_id bigint, p_username text, p_display_name text,
  p_role text, p_pin text, p_active boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare a record; uname text := lower(trim(coalesce(p_username, '')));
begin
  select * into a from st_auth(p_token, array['manager']);
  if uname !~ '^[a-z0-9._-]{2,30}$' then perform st_err('ST400', 'Login name: 2–30 letters, numbers, dot, dash or underscore'); end if;
  if p_role not in ('busser','runner','host','bartender','manager') then perform st_err('ST400', 'Unknown role'); end if;
  if p_pin is not null and p_pin !~ '^\d{4,8}$' then perform st_err('ST400', 'PIN must be 4–8 digits'); end if;
  if p_id = a.staff_id and (not p_active or p_role <> 'manager') then perform st_err('ST400', 'You can’t turn off or demote your own login'); end if;
  if exists (select 1 from st_staff where lower(username) = uname and id is distinct from p_id) then perform st_err('ST400', 'That login name is taken'); end if;
  if p_id is null then
    if p_pin is null then perform st_err('ST400', 'A new person needs a PIN'); end if;
    insert into st_staff (username, display_name, role, pin_hash, active)
      values (uname, coalesce(nullif(trim(p_display_name), ''), uname), p_role, crypt(p_pin, gen_salt('bf')), coalesce(p_active, true));
  else
    update st_staff set username = uname, display_name = coalesce(nullif(trim(p_display_name), ''), uname), role = p_role,
      active = coalesce(p_active, true), pin_hash = case when p_pin is null then pin_hash else crypt(p_pin, gen_salt('bf')) end
    where id = p_id;
    if not found then perform st_err('ST404', 'No such person'); end if;
    if not coalesce(p_active, true) or p_pin is not null then
      update st_sessions set ended_at = now() where staff_id = p_id and ended_at is null; -- log out their devices
    end if;
  end if;
  return st_staff_list(p_token);
end $$;

-- First-time setup only: creates the first manager when there are no staff yet.
-- Run in the SQL editor:  select st_bootstrap_manager('yourname', 'Your Name', '123456');
create or replace function st_bootstrap_manager(p_username text, p_display_name text, p_pin text) returns text
language plpgsql security definer set search_path = public, extensions as $$
begin
  if exists (select 1 from st_staff) then perform st_err('ST409', 'Staff already exist. Use the Staff tab.'); end if;
  if p_pin !~ '^\d{4,8}$' then perform st_err('ST400', 'PIN must be 4–8 digits'); end if;
  insert into st_staff (username, display_name, role, pin_hash) values (lower(trim(p_username)), p_display_name, 'manager', crypt(p_pin, gen_salt('bf')));
  return 'Manager created. Log in to ServTek as ' || lower(trim(p_username));
end $$;

-- ---------- permissions ----------
-- Functions are callable by everyone by default in Postgres; lock all down, then open only the API.
revoke all on all functions in schema public from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all functions in schema public from anon, authenticated';
    execute 'grant execute on function st_login(text,text,text), st_logout(text), st_me(text), st_queue(text),
      st_create_request(text,text,text,text,text,text,text,text), st_complete(text,bigint), st_dispatch(text,bigint),
      st_cancel(text,bigint), st_set_visit_check(text,bigint,text), st_requests_between(text,timestamptz,timestamptz),
      st_toast_counts(text,date), st_set_toast_count(text,date,text,text,int), st_staff_list(text),
      st_staff_save(text,bigint,text,text,text,text,boolean) to anon, authenticated';
  end if;
end $$;
-- st_bootstrap_manager stays callable only from the SQL editor (database owner).
