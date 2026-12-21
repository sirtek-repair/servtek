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
-- Secret used to look a PIN up (PIN-only login). Never leaves the database (row-level security, no policies).
insert into st_settings (key, value) values ('pin_secret', to_jsonb(encode(extensions.gen_random_bytes(32), 'hex')))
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
-- Which dashboards each person may open (toggled by a manager). Manager access opens every dashboard.
-- role = their first dashboard, kept for older reports.
alter table st_staff add column if not exists dashboards text[] not null default '{}';
-- PIN-only login: each person's PIN is unique. pin_key = keyed hash of the PIN for lookup (null until first
-- login after the upgrade for people added before it). The username is no longer used.
alter table st_staff add column if not exists pin_key text;
alter table st_staff alter column username drop not null;
create unique index if not exists st_staff_pin_key on st_staff (pin_key) where active;
update st_staff set dashboards = array[role] where dashboards = '{}';
-- The demo account (PIN "demo") only ever sees demo requests and never sees real staff or data.
alter table st_staff add column if not exists is_demo boolean not null default false;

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
-- The dashboard this device is using right now (null = still picking one).
alter table st_sessions add column if not exists role text;
update st_sessions ss set role = s.role from st_staff s where s.id = ss.staff_id and ss.role is null and ss.ended_at is null;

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

-- Request flows (added after v1; these lines also upgrade an existing database):
--   target_role 'bartender' : busser  → bar iPad of one side (drinks)
--   target_role 'host'      : runner  → host (section requests)
--   target_role 'busser'    : bartender → busser (bar supplies, with a quantity)
--   target_role 'runner'    : runner logs a guest request and handles it themselves (tracked, nobody alerted)
alter table st_requests add column if not exists target_role text not null default 'bartender';
alter table st_requests add column if not exists quantity integer not null default 1;
alter table st_requests alter column section drop not null;
alter table st_requests alter column side drop not null; -- supplies the manager sends to the busser are for the bar as a whole
alter table st_requests drop constraint if exists st_requests_item_type_check;
alter table st_requests add constraint st_requests_item_type_check
  check (item_type in ('drink','food','napkins','utensils','check','other','supply'));
alter table st_requests drop constraint if exists st_requests_target_role_check;
alter table st_requests add constraint st_requests_target_role_check check (target_role in ('bartender','host','busser','runner'));
alter table st_requests drop constraint if exists st_requests_quantity_check;
alter table st_requests add constraint st_requests_quantity_check check (quantity between 1 and 99);
create index if not exists st_requests_target on st_requests (target_role, status);
alter table st_requests add column if not exists seat text;
-- Manager nudge: flashes the request on the receiving screen.
alter table st_requests add column if not exists nudged_at timestamptz;
alter table st_requests add column if not exists nudged_by bigint references st_staff(id);
alter table st_requests add column if not exists nudge_count integer not null default 0;
alter table st_requests add column if not exists demo boolean not null default false; -- sent from the demo account -- exact table / bar seat for runner requests, e.g. T4, B11

-- Optional "Server visited in 5 min?" — one answer per request, not used for dispatch.
create table if not exists st_visit_checks (
  request_id  bigint primary key references st_requests(id),
  answer      text not null check (answer in ('yes','no','10+')),
  recorded_by bigint not null references st_staff(id),
  recorded_at timestamptz not null default now()
);

-- Old manager-entered Toast drink counts (reconciliation removed; table kept so no data is deleted).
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
drop function if exists st_auth(text, text[]);
create or replace function st_auth(p_token text, p_roles text[] default null)
returns table (staff_id bigint, display_name text, role text, side text, demo boolean)
language plpgsql security definer set search_path = public, extensions as $$
declare r record;
begin
  select s.id as staff_id, s.display_name, ss.role, ss.side, s.is_demo as demo into r
  from st_sessions ss join st_staff s on s.id = ss.staff_id
  where ss.token = p_token and ss.ended_at is null and ss.expires_at > now() and s.active;
  if not found then perform st_err('ST401', 'Not logged in'); end if;
  if p_roles is not null and not (coalesce(r.role, '') = any (p_roles)) then perform st_err('ST403', 'Not allowed for your role'); end if;
  return query select r.staff_id, r.display_name, r.role, r.side, r.demo;
end $$;

create or replace function st_request_json(r st_requests) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(r) - 'client_key' || jsonb_build_object(
    'created_by_name', (select display_name from st_staff where id = r.created_by),
    'nudged_by_name', (select display_name from st_staff where id = r.nudged_by));
$$;

-- Escalate open requests past the overdue threshold with no DISPATCH or DONE.
create or replace function st_sweep() returns void
language sql security definer set search_path = public as $$
  update st_requests set status = 'escalated', escalated_at = now()
  where status = 'open' and created_at <= now() - make_interval(mins => st_setting_int('overdue_minutes', 3));
$$;

-- Sides with a bartender iPad checked in within the last 20 seconds (demo and real staff are kept apart).
drop function if exists st_staffed_sides();
create or replace function st_staffed_sides(p_demo boolean default false) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct ss.side), '{}') from st_sessions ss join st_staff s on s.id = ss.staff_id
  where ss.role = 'bartender' and s.active and s.is_demo = p_demo and ss.side is not null and ss.ended_at is null
    and ss.expires_at > now() and ss.last_seen > now() - interval '20 seconds';
$$;

-- Who is on each bar side right now: {"window": ["Alex"], "left": ["Sam"]} (same 20-second rule as staffed sides).
drop function if exists st_bartenders_by_side();
create or replace function st_bartenders_by_side(p_demo boolean default false) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(side, names), '{}') from (
    select ss.side, jsonb_agg(distinct s.display_name) as names
    from st_sessions ss join st_staff s on s.id = ss.staff_id
    where ss.role = 'bartender' and s.active and s.is_demo = p_demo and ss.side is not null and ss.ended_at is null
      and ss.expires_at > now() and ss.last_seen > now() - interval '20 seconds'
    group by ss.side) q;
$$;

-- Who is on which dashboard right now (device checked in within 2 minutes), for the manager:
-- {"busser": ["Ana"], "runner": ["Ben"], "host": ["Cy"], "bartender:window": ["Dee"], "bartender:left": ["Eli"], "manager": [...]}
create or replace function st_on_duty(p_demo boolean default false) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(k, names), '{}') from (
    select case when ss.role = 'bartender' then 'bartender:' || coalesce(ss.side, '') else ss.role end as k,
           jsonb_agg(distinct s.display_name) as names
    from st_sessions ss join st_staff s on s.id = ss.staff_id
    where ss.role is not null and s.active and s.is_demo = p_demo and ss.ended_at is null
      and ss.expires_at > now() and ss.last_seen > now() - interval '2 minutes'
    group by 1) q;
$$;

-- ---------- login ----------
create or replace function st_allowed_dashboards(d text[]) returns text[]
language sql immutable as $$
  select case when 'manager' = any (d) then array['busser','runner','host','bartender','manager']
         else array(select x from unnest(array['busser','runner','host','bartender','manager']) x where x = any (d)) end;
$$;

create or replace function st_user_json(p_staff bigint, p_role text, p_side text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', s.id, 'display_name', s.display_name,
    'role', p_role, 'side', p_side, 'dashboards', to_jsonb(st_allowed_dashboards(s.dashboards)), 'demo', s.is_demo)
  from st_staff s where s.id = p_staff;
$$;

create or replace function st_pin_key(p_pin text) returns text
language sql stable security definer set search_path = public, extensions as $$
  select encode(hmac(p_pin, (select value #>> '{}' from st_settings where key = 'pin_secret'), 'sha256'), 'hex');
$$;

-- Wrong-PIN throttle key: the device's network address when Supabase passes it, else one shared key.
create or replace function st_client_key() returns text
language sql stable as $$
  select coalesce(nullif(trim(split_part(coalesce(
    nullif(current_setting('request.headers', true), '')::json->>'x-forwarded-for', ''), ',', 1)), ''), 'all');
$$;

-- PIN-only login. Returns {token, user} on success, or {error, message} for a wrong PIN.
-- Someone with one dashboard goes straight to it; with several, user.role is null until st_switch picks one.
drop function if exists st_login(text,text,text);
create or replace function st_login(p_pin text, p_side text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare s st_staff; tok text; hrs int := st_setting_int('session_hours', 16); allowed text[]; role_ text; side_ text;
  pin text := trim(coalesce(p_pin, '')); k text := st_pin_key(lower(trim(coalesce(p_pin, '')))); ck text := st_client_key(); n int;
begin
  if (select count(*) from st_login_failures where username = ck and failed_at > now() - interval '5 minutes') >= 20 then
    perform st_err('ST429', 'Too many wrong PINs. Wait 5 minutes or ask a manager.');
  end if;
  select * into s from st_staff where pin_key = k and active;
  if not found and pin ~ '^\d{4,8}$' then
    -- people added before PIN-only login: check their PIN once, then store the lookup key
    select count(*) into n from st_staff where pin_key is null and active and pin_hash = crypt(pin, pin_hash);
    if n > 1 then perform st_err('ST409', 'Two people share this PIN. A manager needs to change one of them.'); end if;
    select * into s from st_staff where pin_key is null and active and pin_hash = crypt(pin, pin_hash);
    if found then update st_staff set pin_key = k where id = s.id; end if;
  end if;
  if s.id is null then
    -- Returned, not raised: raising would roll back this failure record and the lockout would never trigger.
    insert into st_login_failures (username) values (ck);
    return jsonb_build_object('error', 'ST401', 'message', 'Wrong PIN');
  end if;
  allowed := st_allowed_dashboards(s.dashboards);
  if cardinality(allowed) = 0 then perform st_err('ST403', 'No dashboards are turned on for you. Ask a manager.'); end if;
  if cardinality(allowed) = 1 then role_ := allowed[1]; end if;
  if role_ = 'bartender' then
    if coalesce(p_side, '') = '' then perform st_err('ST_SIDE', 'Pick the bar side for this iPad'); end if;
    side_ := left(p_side, 40);
  end if;
  tok := encode(gen_random_bytes(32), 'hex');
  insert into st_sessions (token, staff_id, role, side, expires_at) values (tok, s.id, role_, side_, now() + make_interval(hours => hrs));
  return jsonb_build_object('token', tok, 'user', st_user_json(s.id, role_, side_));
end $$;

-- Switch this device to another dashboard the person is allowed to use (bartender needs a side).
create or replace function st_switch(p_token text, p_role text, p_side text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; d text[]; side_ text;
begin
  select * into a from st_auth(p_token);
  select st_allowed_dashboards(dashboards) into d from st_staff where id = a.staff_id;
  if not (coalesce(p_role, '') = any (d)) then perform st_err('ST403', 'That dashboard isn’t turned on for you'); end if;
  if p_role = 'bartender' then
    if coalesce(trim(p_side), '') = '' then perform st_err('ST_SIDE', 'Pick the bar side for this iPad'); end if;
    side_ := left(p_side, 40);
  end if;
  update st_sessions set role = p_role, side = side_, last_seen = now() where token = p_token;
  return jsonb_build_object('user', st_user_json(a.staff_id, p_role, side_));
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
  return st_user_json(a.staff_id, a.role, a.side);
end $$;

-- ---------- live queue (also the device check-in / heartbeat) ----------
-- Returns the same "snapshot" each screen renders, scoped to the caller's role:
--   bartender: drinks for their side (+ sides with no bartender, flagged covering) and their side's supply requests
--   busser:    every supply request from the bars + the drinks they sent
--   runner:    the requests they sent to the host
--   host:      requests sent to the host
--   manager:   everything
create or replace function st_queue(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; staffed text[]; reqs jsonb; covering text[] := '{}'; all_sides text[];
begin
  select * into a from st_auth(p_token);
  update st_sessions set last_seen = now() where token = p_token;
  perform st_sweep();
  staffed := st_staffed_sides(a.demo);
  select coalesce(jsonb_agg(st_request_json(r) || jsonb_build_object(
           'overdue', now() - r.created_at > make_interval(mins => st_setting_int('overdue_minutes', 3)))
           order by r.created_at, r.id), '[]')
    into reqs
  from st_requests r where r.status in ('open', 'escalated', 'dispatched') and r.demo = a.demo;

  if a.role = 'bartender' then
    select coalesce(array_agg(distinct x), '{}') into all_sides from (
      select side as x from st_requests where status in ('open','escalated','dispatched') and target_role = 'bartender' and demo = a.demo
      union select unnest(staffed)) q;
    select coalesce(array_agg(x), '{}') into covering from unnest(all_sides) x where x <> a.side and not (x = any (staffed));
    select coalesce(jsonb_agg(e || jsonb_build_object('covering', e->>'target_role' = 'bartender' and e->>'side' <> a.side)), '[]') into reqs
      from jsonb_array_elements(reqs) e
      where (e->>'target_role' = 'bartender' and (e->>'side' = a.side or e->>'side' = any (covering)))
         or (e->>'target_role' = 'busser' and e->>'side' = a.side);
  elsif a.role = 'busser' then
    select coalesce(jsonb_agg(e), '[]') into reqs from jsonb_array_elements(reqs) e
      where e->>'target_role' = 'busser' or (e->>'created_by')::bigint = a.staff_id;
  elsif a.role = 'runner' then
    select coalesce(jsonb_agg(e), '[]') into reqs from jsonb_array_elements(reqs) e where (e->>'created_by')::bigint = a.staff_id;
  elsif a.role = 'host' then
    select coalesce(jsonb_agg(e), '[]') into reqs from jsonb_array_elements(reqs) e where e->>'target_role' = 'host';
  elsif a.role is distinct from 'manager' then
    reqs := '[]'; -- no dashboard picked yet: nothing
  end if;

  return jsonb_build_object('type', 'snapshot', 'server_now', now(), 'requests', reqs,
    'staffed_sides', to_jsonb(staffed), 'bartenders', st_bartenders_by_side(a.demo), 'side', a.side, 'covering_sides', to_jsonb(covering),
    'on_duty', case when a.role = 'manager' then st_on_duty(a.demo) end,
    'overdue_minutes', st_setting_int('overdue_minutes', 3));
end $$;

-- ---------- request actions ----------
drop function if exists st_create_request(text,text,text,text,text,text,text,text);
drop function if exists st_create_request(text,text,text,text,text,text,int,text,text);

-- Busser → bartender (p_target 'bartender': a drink for one bar side, no section)
-- Runner → host      (p_target 'host': a section request; p_side is that section's side, for reports)
-- Runner, self       (p_target 'runner': same as host, but the runner handles it; only tracked)
create or replace function st_create_request(p_token text, p_target text, p_section text, p_seat text, p_side text,
  p_item_type text, p_item_text text, p_quantity int default 1, p_transcript_raw text default null, p_client_key text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a record; r st_requests; txt text := left(trim(coalesce(p_item_text, '')), 200); sec text := nullif(trim(coalesce(p_section, '')), '');
  seat_ text := nullif(trim(coalesce(p_seat, '')), '');
begin
  select * into a from st_auth(p_token, array['busser','runner','manager']);
  if p_target = 'bartender' then
    if a.role not in ('busser','manager') then perform st_err('ST403', 'Only the busser sends drinks to the bar'); end if;
    if p_item_type <> 'drink' then perform st_err('ST400', 'Requests to the bar are drinks'); end if;
    sec := null; seat_ := null;
  elsif p_target in ('host', 'runner') then
    if p_target = 'host' and a.role not in ('runner','manager') then perform st_err('ST403', 'Only runners send requests to the host'); end if;
    if p_target = 'runner' and a.role <> 'runner' then perform st_err('ST403', 'Only runners log requests they handle themselves'); end if;
    if sec is null or length(sec) > 40 then perform st_err('ST400', 'Pick a section'); end if;
    if length(seat_) > 20 then perform st_err('ST400', 'Seat name is too long'); end if;
    if p_item_type not in ('drink','food','napkins','utensils','check','other') then perform st_err('ST400', 'Unknown item type'); end if;
  else
    perform st_err('ST400', 'Unknown destination');
  end if;
  if coalesce(trim(p_side), '') = '' or length(p_side) > 40 then perform st_err('ST400', 'Pick a side'); end if;
  if txt = '' then perform st_err('ST400', 'Item text is empty'); end if;
  if coalesce(p_quantity, 1) not between 1 and 99 then perform st_err('ST400', 'Quantity must be 1–99'); end if;
  if p_client_key is not null then
    select * into r from st_requests where client_key = left(p_client_key, 64);
    if found then return jsonb_build_object('request', st_request_json(r), 'duplicate', true); end if;
  end if;
  insert into st_requests (target_role, section, seat, side, item_type, item_text, quantity, transcript_raw, created_by, client_key, demo)
    values (p_target, sec, seat_, p_side, p_item_type, txt, coalesce(p_quantity, 1), left(p_transcript_raw, 1000), a.staff_id, left(p_client_key, 64), a.demo)
    returning * into r;
  return jsonb_build_object('request', st_request_json(r), 'duplicate', false, 'undo_ms', 10000);
end $$;

-- Bartender → busser: several supplies in one tap, e.g. [{"item_text":"Ice","quantity":2},{"item_text":"Oranges","quantity":1}].
-- The side is the bartender iPad's side. A manager's supply requests are for the bar as a whole (side optional).
create or replace function st_create_supplies(p_token text, p_items jsonb, p_client_key text default null, p_side text default null,
  p_transcript_raw text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a record; side_ text; it jsonb; i int := 0; r st_requests; out jsonb := '[]'; key text; txt text; qty int;
begin
  select * into a from st_auth(p_token, array['bartender','manager']);
  side_ := case when a.role = 'bartender' then a.side else left(nullif(trim(coalesce(p_side, '')), ''), 40) end;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then perform st_err('ST400', 'Nothing to send'); end if;
  if jsonb_array_length(p_items) > 30 then perform st_err('ST400', 'Too many items at once'); end if;
  if p_client_key is not null and exists (select 1 from st_requests where client_key = left(p_client_key, 56) || ':0') then
    select coalesce(jsonb_agg(st_request_json(x) order by x.id), '[]') into out from st_requests x where x.client_key like left(p_client_key, 56) || ':%';
    return jsonb_build_object('requests', out, 'duplicate', true);
  end if;
  for it in select * from jsonb_array_elements(p_items) loop
    txt := left(trim(coalesce(it->>'item_text', '')), 200);
    qty := coalesce((it->>'quantity')::int, 1);
    if txt = '' then perform st_err('ST400', 'An item is empty'); end if;
    if qty not between 1 and 99 then perform st_err('ST400', 'Quantity must be 1–99'); end if;
    key := case when p_client_key is null then null else left(p_client_key, 56) || ':' || i end;
    insert into st_requests (target_role, section, side, item_type, item_text, quantity, transcript_raw, created_by, client_key, demo)
      values ('busser', null, side_, 'supply', txt, qty, case when i = 0 then left(p_transcript_raw, 1000) end, a.staff_id, key, a.demo)
      returning * into r;
    out := out || jsonb_build_array(st_request_json(r));
    i := i + 1;
  end loop;
  return jsonb_build_object('requests', out, 'duplicate', false, 'undo_ms', 10000);
exception when invalid_text_representation then
  perform st_err('ST400', 'Quantity must be a number'); return null;
end $$;

drop function if exists st_active_request(bigint);
create or replace function st_active_request(p_id bigint, p_demo boolean) returns st_requests
language plpgsql security definer set search_path = public as $$
declare r st_requests;
begin
  select * into r from st_requests where id = p_id and demo = p_demo for update;
  if not found then perform st_err('ST404', 'Request not found'); end if;
  if r.status not in ('open','escalated','dispatched') then perform st_err('ST409', 'Request is already ' || r.status); end if;
  return r;
end $$;

-- DONE: the manager, whoever sent it, or whoever it was sent to.
create or replace function st_complete(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; r st_requests; ok boolean;
begin
  select * into a from st_auth(p_token);
  r := st_active_request(p_id, a.demo);
  ok := a.role = 'manager' or r.created_by = a.staff_id
     or (r.target_role = 'bartender' and a.role = 'bartender' and (r.side = a.side or not (r.side = any (st_staffed_sides(a.demo)))))
     or (r.target_role = 'busser' and a.role = 'busser')
     or (r.target_role = 'busser' and a.role = 'bartender' and r.side = a.side)
     or (r.target_role = 'host' and a.role = 'host');
  if not ok then perform st_err('ST403', 'This request isn’t yours to complete'); end if;
  update st_requests set status = 'done', completed_at = now(), completed_by = a.staff_id where id = p_id returning * into r;
  return jsonb_build_object('request', st_request_json(r));
end $$;

-- DISPATCH: host calls a server over for a runner request (keeps the first time).
create or replace function st_dispatch(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; r st_requests;
begin
  select * into a from st_auth(p_token, array['host','manager']);
  r := st_active_request(p_id, a.demo);
  if r.target_role <> 'host' then perform st_err('ST400', 'Only requests sent to the host are dispatched'); end if;
  if r.dispatched_at is null then
    update st_requests set status = 'dispatched', dispatched_at = now(), dispatched_by = a.staff_id where id = p_id returning * into r;
  end if;
  return jsonb_build_object('request', st_request_json(r));
end $$;

-- NUDGE (manager): flashes an open request on the screen it was sent to. Repeat taps within 10 s are ignored.
create or replace function st_nudge(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; r st_requests;
begin
  select * into a from st_auth(p_token, array['manager']);
  r := st_active_request(p_id, a.demo);
  if r.nudged_at is null or r.nudged_at < now() - interval '10 seconds' then
    update st_requests set nudged_at = now(), nudged_by = a.staff_id, nudge_count = nudge_count + 1 where id = p_id returning * into r;
  end if;
  return jsonb_build_object('request', st_request_json(r));
end $$;

-- Undo a mistaken send: sender only, within 10 seconds, before dispatch. Managers any time.
create or replace function st_cancel(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; r st_requests;
begin
  select * into a from st_auth(p_token);
  r := st_active_request(p_id, a.demo);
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
  if not exists (select 1 from st_requests where id = p_id and demo = a.demo) then perform st_err('ST404', 'Request not found'); end if;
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
declare a record;
begin
  select * into a from st_auth(p_token, array['manager']);
  if p_to - p_from > interval '4 days' then perform st_err('ST400', 'Range too large'); end if;
  return (select coalesce(jsonb_agg(st_request_json(r) || jsonb_build_object(
      'created_by_role', case r.target_role when 'bartender' then 'busser' when 'host' then 'runner' when 'runner' then 'runner' else 'bartender' end,
      'dispatched_by_name', (select display_name from st_staff where id = r.dispatched_by),
      'completed_by_name', (select display_name from st_staff where id = r.completed_by),
      'cancelled_by_name', (select display_name from st_staff where id = r.cancelled_by),
      'visit_check', (select answer from st_visit_checks v where v.request_id = r.id))
    order by r.created_at, r.id), '[]')
    from st_requests r where r.created_at >= p_from and r.created_at < p_to and r.demo = a.demo);
end $$;

-- Toast reconciliation was removed; the old st_toast_counts table is left as is (unused).
drop function if exists st_set_toast_count(text,date,text,text,int);
drop function if exists st_toast_counts(text,date);

-- ---------- staff management (manager) ----------
create or replace function st_staff_list(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token, array['manager']);
  -- the demo account sees only itself; managers never see the demo account here
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'display_name', display_name,
            'role', role, 'dashboards', to_jsonb(dashboards), 'active', active)
            order by active desc, ('manager' = any (dashboards)) desc, lower(display_name)), '[]') from st_staff where is_demo = a.demo);
end $$;

-- PIN rules: 4–8 digits for everyone; unique per person.
create or replace function st_check_pin(p_pin text, p_manager boolean, p_except bigint) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_pin !~ '^\d{4,8}$' then perform st_err('ST400', 'PIN must be 4–8 digits'); end if;
  if exists (select 1 from st_staff where active and id is distinct from p_except
               and (pin_key = st_pin_key(p_pin) or (pin_key is null and pin_hash = crypt(p_pin, pin_hash)))) then
    perform st_err('ST400', 'That PIN is already used by someone. Pick another.');
  end if;
end $$;

drop function if exists st_staff_save(text,bigint,text,text,text[],text,boolean);
drop function if exists st_staff_save(text,bigint,text,text,text,text,boolean);
-- Add a person (p_id null) or update one. p_dashboards = the dashboards they may open. p_pin null = keep the current PIN.
create or replace function st_staff_save(p_token text, p_id bigint, p_display_name text,
  p_dashboards text[], p_pin text, p_active boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare a record; nm text := left(trim(coalesce(p_display_name, '')), 40); d text[]; old st_staff; pin text := nullif(trim(coalesce(p_pin, '')), '');
begin
  select * into a from st_auth(p_token, array['manager']);
  if a.demo then perform st_err('ST403', 'The demo account can’t change staff'); end if;
  d := array(select x from unnest(array['manager','bartender','host','runner','busser']) x where x = any (coalesce(p_dashboards, '{}')));
  if nm = '' then perform st_err('ST400', 'Enter a name'); end if;
  if cardinality(d) = 0 then perform st_err('ST400', 'Turn on at least one dashboard'); end if;
  if cardinality(d) <> cardinality(array(select distinct x from unnest(coalesce(p_dashboards, '{}')) x)) then
    perform st_err('ST400', 'Unknown dashboard');
  end if;
  if p_id = a.staff_id and (not coalesce(p_active, true) or not ('manager' = any (d))) then
    perform st_err('ST400', 'You can’t turn off your own login or your own manager access');
  end if;
  if p_id is null then
    if pin is null then perform st_err('ST400', 'A new person needs a PIN'); end if;
    perform st_check_pin(pin, 'manager' = any (d), null);
    insert into st_staff (display_name, role, dashboards, pin_hash, pin_key, active)
      values (nm, d[1], d, crypt(pin, gen_salt('bf')), st_pin_key(pin), coalesce(p_active, true));
  else
    select * into old from st_staff where id = p_id and not is_demo;
    if not found then perform st_err('ST404', 'No such person'); end if;
    if pin is not null then perform st_check_pin(pin, 'manager' = any (d), p_id); end if;
    if coalesce(p_active, true) and not old.active and pin is null then
      perform st_check_pin_free(p_id); -- turning a login back on: their PIN must still be unique
    end if;
    update st_staff set display_name = nm, role = d[1], dashboards = d, active = coalesce(p_active, true),
      pin_hash = case when pin is null then pin_hash else crypt(pin, gen_salt('bf')) end,
      pin_key = case when pin is null then pin_key else st_pin_key(pin) end
    where id = p_id;
    if not coalesce(p_active, true) or pin is not null then
      update st_sessions set ended_at = now() where staff_id = p_id and ended_at is null; -- log out their devices
    elsif st_allowed_dashboards(old.dashboards) <> st_allowed_dashboards(d) then
      -- a device on a dashboard that was just turned off goes back to the dashboard picker
      update st_sessions set role = null, side = null
      where staff_id = p_id and ended_at is null and not (coalesce(role, '') = any (st_allowed_dashboards(d)));
    end if;
  end if;
  return st_staff_list(p_token);
end $$;

create or replace function st_check_pin_free(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare k text;
begin
  select pin_key into k from st_staff where id = p_id;
  if k is null then perform st_err('ST400', 'Set a new PIN to turn this login back on'); end if;
  if exists (select 1 from st_staff where active and pin_key = k and id <> p_id) then
    perform st_err('ST400', 'Someone else now uses this person’s PIN. Set a new PIN to turn them back on.');
  end if;
end $$;

drop function if exists st_sessions_list(text);

-- Anyone changes their own PIN from their logged-in device. Logs out their other devices.
drop function if exists st_change_pin(text,text,text);
create or replace function st_change_pin(p_token text, p_new text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare a record; s st_staff; pin text := trim(coalesce(p_new, ''));
begin
  select * into a from st_auth(p_token);
  if a.demo then perform st_err('ST403', 'The demo account’s PIN can’t be changed'); end if;
  select * into s from st_staff where id = a.staff_id;
  perform st_check_pin(pin, 'manager' = any (s.dashboards), s.id);
  update st_staff set pin_hash = crypt(pin, gen_salt('bf')), pin_key = st_pin_key(pin) where id = s.id;
  update st_sessions set ended_at = now() where staff_id = s.id and ended_at is null and token <> p_token;
  return jsonb_build_object('ok', true);
end $$;

-- First-time setup only: creates the first manager when there are no staff yet.
-- Run in the SQL editor:  select st_bootstrap_manager('Your Name', '123456');   (PIN: 4–8 digits)
drop function if exists st_bootstrap_manager(text,text,text);
create or replace function st_bootstrap_manager(p_display_name text, p_pin text) returns text
language plpgsql security definer set search_path = public, extensions as $$
begin
  if exists (select 1 from st_staff where not is_demo) then perform st_err('ST409', 'Staff already exist. Use the Staff tab.'); end if;
  if p_pin !~ '^\d{4,8}$' then perform st_err('ST400', 'PINs must be 4–8 digits'); end if;
  insert into st_staff (display_name, role, dashboards, pin_hash, pin_key)
    values (trim(p_display_name), 'manager', array['manager'], crypt(p_pin, gen_salt('bf')), st_pin_key(p_pin));
  return 'Manager created. Log in to ServTek with your PIN.';
end $$;

-- ---------- guest wi-fi (shown to guests as a QR code) ----------
create or replace function st_wifi(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token);
  if a.demo then return '{"ssid": "Demo Guest WiFi", "password": "welcome2servtek", "security": "WPA"}'; end if;
  return coalesce((select value from st_settings where key = 'guest_wifi'), '{}');
end $$;

create or replace function st_wifi_save(p_token text, p_ssid text, p_password text, p_security text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; ssid text := trim(coalesce(p_ssid, '')); pw text := coalesce(p_password, '');
  sec text := case when coalesce(p_password, '') = '' then 'nopass' else coalesce(nullif(p_security, ''), 'WPA') end;
begin
  select * into a from st_auth(p_token, array['manager']);
  if a.demo then perform st_err('ST403', 'The demo account can’t change the wi-fi'); end if;
  if ssid = '' then delete from st_settings where key = 'guest_wifi'; return '{}'; end if;
  if length(ssid) > 32 then perform st_err('ST400', 'Wi-Fi names are at most 32 characters'); end if;
  if length(pw) > 63 then perform st_err('ST400', 'Wi-Fi passwords are at most 63 characters'); end if;
  if sec not in ('WPA', 'WEP', 'nopass') then perform st_err('ST400', 'Unknown wi-fi security'); end if;
  insert into st_settings (key, value) values ('guest_wifi', jsonb_build_object('ssid', ssid, 'password', pw, 'security', sec))
    on conflict (key) do update set value = excluded.value;
  return st_wifi(p_token);
end $$;

-- ---------- demo account ----------
-- PIN "demo". Opens every dashboard, but only sees requests sent from the demo account, no real staff, no real reports.
insert into st_staff (display_name, role, dashboards, pin_hash, pin_key, is_demo)
  select 'Demo', 'manager', array['manager'], extensions.crypt('demo', extensions.gen_salt('bf')), st_pin_key('demo'), true
  where not exists (select 1 from st_staff where is_demo);

-- ---------- permissions ----------
-- Functions are callable by everyone by default in Postgres; lock all down, then open only the API.
revoke all on all functions in schema public from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all functions in schema public from anon, authenticated';
    execute 'grant execute on function st_login(text,text), st_switch(text,text,text), st_logout(text), st_me(text), st_queue(text),
      st_create_request(text,text,text,text,text,text,text,int,text,text),
      st_create_supplies(text,jsonb,text,text,text), st_complete(text,bigint), st_dispatch(text,bigint),
      st_cancel(text,bigint), st_set_visit_check(text,bigint,text), st_requests_between(text,timestamptz,timestamptz),
      st_staff_list(text),
      st_staff_save(text,bigint,text,text[],text,boolean), st_change_pin(text,text), st_nudge(text,bigint),
      st_wifi(text), st_wifi_save(text,text,text,text) to anon, authenticated';
  end if;
end $$;
-- st_bootstrap_manager stays callable only from the SQL editor (database owner).
