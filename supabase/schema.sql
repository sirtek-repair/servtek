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
--
-- Restaurants: one database serves several restaurants. Every person and request belongs to one
-- restaurant, and every function only reads and changes the logged-in person's restaurant.
-- The owner account (SiR Tek) is separate from every restaurant: it logs in on admin.html with a name and
-- password, has no dashboards, and manages restaurants, their staff, floor, wi-fi and reports.
-- =====================================================================

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------- tables ----------
create table if not exists st_settings (
  key   text primary key,
  value jsonb not null
);
insert into st_settings (key, value) values ('overdue_minutes', '3'), ('session_hours', '12')
  on conflict (key) do nothing;
-- Staff are logged out 12 hours after they log in (was 16). Logins already open end 12 hours after they started.
update st_settings set value = '12' where key = 'session_hours' and value = '16';
-- Secret used to look a PIN up (PIN-only login). Never leaves the database (row-level security, no policies).
insert into st_settings (key, value) values ('pin_secret', to_jsonb(encode(extensions.gen_random_bytes(32), 'hex')))
  on conflict (key) do nothing;

-- Each restaurant: its short code (used to link a device, e.g. millys), name, floor setup and guest wi-fi.
create table if not exists st_restaurants (
  id         bigint generated always as identity primary key,
  code       text not null unique check (code ~ '^[a-z0-9-]{2,30}$'),
  name       text not null,
  floor      jsonb not null default '{}',
  wifi       jsonb not null default '{}',
  is_demo    boolean not null default false,
  created_at timestamptz not null default now()
);
-- Starting floor for a new restaurant (its manager changes it in Admin → floor).
create or replace function st_default_floor() returns jsonb language sql immutable as $f$
  select $j${"sides": {"bar": {"label": "BAR", "header": "Bar"}}, "sections": [{"id": "tables", "label": "TABLES", "seats": "T1–T10", "side": "bar", "seat_list": ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T10"]}, {"id": "bar", "label": "BAR", "seats": "B1–B10", "side": "bar", "seat_list": ["B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10"]}], "supplies": ["Ice", "Oranges", "Prosecco", "Coke", "Diet Coke", "Ginger Ale", "Tonic Water", "Ginger Beer"], "timezone": "America/New_York", "hour_blocks": [{"label": "5–7", "start": "17:00", "end": "19:00"}, {"label": "7–9", "start": "19:00", "end": "21:00"}, {"label": "9–close", "start": "21:00", "end": "05:00"}], "night_rollover_hour": 5}$j$::jsonb
$f$;
insert into st_restaurants (code, name, floor) values ('millys', 'Milly''s', $j${"sides": {"window": {"label": "WINDOW SIDE", "header": "Window side"}, "left": {"label": "BATHROOM SIDE", "header": "Bathroom side"}}, "sections": [{"id": "tables", "label": "TABLES", "seats": "T1–T10", "side": "left", "seat_list": ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T10"]}, {"id": "bar", "label": "BAR", "seats": "B1–B12", "side": "left", "seat_list": ["B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10", "B11", "B12"]}, {"id": "window_tables", "label": "WINDOW TABLES", "seats": "WT1–WT4", "side": "window", "seat_list": ["WT1", "WT2", "WT3", "WT4"]}, {"id": "window_bar", "label": "WINDOW BAR", "seats": "WB1, WB2", "side": "window", "seat_list": ["WB1", "WB2"]}, {"id": "outdoor", "label": "OUTDOOR", "seats": "OD1–OD4", "side": "window", "seat_list": ["OD1", "OD2", "OD3", "OD4"]}], "supplies": ["Ice", "Oranges", "Prosecco", "Coke", "Diet Coke", "Ginger Ale", "Tonic Water", "Ginger Beer"], "timezone": "America/New_York", "hour_blocks": [{"label": "5–7", "start": "17:00", "end": "19:00"}, {"label": "7–9", "start": "19:00", "end": "21:00"}, {"label": "9–close", "start": "21:00", "end": "05:00"}], "night_rollover_hour": 5}$j$::jsonb)
  on conflict (code) do nothing;
insert into st_restaurants (code, name, floor) values ('rays', 'Ray''s', st_default_floor()) on conflict (code) do nothing;
insert into st_restaurants (code, name, floor, is_demo)
  select 'demo', 'ServTek Demo', floor, true from st_restaurants where code = 'millys'
  on conflict (code) do nothing;
alter table st_restaurants add column if not exists active boolean not null default true; -- off: nobody there can log in
-- One-time setup code the owner gives a new restaurant's manager for signup.html (cleared once used).
alter table st_restaurants add column if not exists setup_code text;
create unique index if not exists st_restaurants_setup_code on st_restaurants (setup_code) where setup_code is not null;
-- Who the owner invited to set it up (staff contact only, never guests); shown on the owner screen.
alter table st_restaurants add column if not exists invite_name text;
-- Street address, so two restaurants with the same name (two Milly's) are easy to tell apart.
alter table st_restaurants add column if not exists address text;
alter table st_restaurants add column if not exists zip text;
-- Codes a restaurant used before the owner changed it: devices set up with one keep working, and no other
-- restaurant can take one.
alter table st_restaurants add column if not exists old_codes text[] not null default '{}';
-- Private demo rooms are throwaway copies of the demo restaurant (code demo-1234) that delete themselves after a day.
alter table st_restaurants add column if not exists demo_expires timestamptz;
alter table st_restaurants add column if not exists invite_email text;
alter table st_restaurants add column if not exists invited_at timestamptz;
-- guest wi-fi used to be one setting for the whole database: it belongs to Milly's
update st_restaurants set wifi = (select value from st_settings where key = 'guest_wifi')
  where code = 'millys' and wifi = '{}' and exists (select 1 from st_settings where key = 'guest_wifi');
delete from st_settings where key = 'guest_wifi';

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
-- each person's own contact details (optional; they add them in Settings → my profile)
alter table st_staff add column if not exists phone text;
alter table st_staff add column if not exists email text;
update st_staff set dashboards = array[role] where dashboards = '{}';
-- The demo account (PIN "demo") only ever sees demo requests and never sees real staff or data.
alter table st_staff add column if not exists is_demo boolean not null default false;
-- Which restaurant each person works at. Everyone from before restaurants is at Milly's (the demo account at the demo).
alter table st_staff add column if not exists restaurant_id bigint references st_restaurants(id);
update st_staff s set restaurant_id = (select r.id from st_restaurants r where r.code = case when s.is_demo then 'demo' else 'millys' end)
  where restaurant_id is null;
alter table st_staff alter column restaurant_id set not null;
-- PINs are unique within a restaurant (two restaurants can both have a 1234). Each device remembers its restaurant.
drop index if exists st_staff_pin_key;
drop index if exists st_staff_pin_key_all;
create unique index if not exists st_staff_pin_key_r on st_staff (restaurant_id, pin_key) where active;
create index if not exists st_staff_restaurant on st_staff (restaurant_id);
-- (Owner powers moved to the separate owner account in st_owners; this old flag is no longer used.)
alter table st_staff add column if not exists is_owner boolean not null default false;
update st_staff set is_owner = false where is_owner;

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
update st_sessions set expires_at = created_at + interval '12 hours'
  where ended_at is null and expires_at > created_at + interval '12 hours';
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
--   target_role 'run'       : host → runner: bring something to the host stand (condiments, side plates, boxes, …)
alter table st_requests add column if not exists target_role text not null default 'bartender';
alter table st_requests add column if not exists quantity integer not null default 1;
-- a manager's edit of an open request (what, how many, where); shown as 'edited' on every screen
alter table st_requests add column if not exists edited_at timestamptz;
alter table st_requests add column if not exists edited_by bigint references st_staff(id);
alter table st_requests alter column section drop not null;
alter table st_requests alter column side drop not null; -- supplies the manager sends to the busser are for the bar as a whole
alter table st_requests drop constraint if exists st_requests_item_type_check;
alter table st_requests add constraint st_requests_item_type_check
  check (item_type in ('drink','food','napkins','utensils','check','other','supply','condiment','plates','boxes','bus'));
alter table st_requests drop constraint if exists st_requests_target_role_check;
alter table st_requests add constraint st_requests_target_role_check check (target_role in ('bartender','host','busser','runner','run'));
alter table st_requests drop constraint if exists st_requests_quantity_check;
alter table st_requests add constraint st_requests_quantity_check check (quantity between 1 and 99);
create index if not exists st_requests_target on st_requests (target_role, status);
alter table st_requests add column if not exists seat text;
-- Manager nudge: flashes the request on the receiving screen.
alter table st_requests add column if not exists nudged_at timestamptz;
alter table st_requests add column if not exists nudged_by bigint references st_staff(id);
alter table st_requests add column if not exists nudge_count integer not null default 0;
alter table st_requests add column if not exists demo boolean not null default false; -- sent from the demo account
-- Which restaurant the request belongs to (the sender's).
alter table st_requests add column if not exists restaurant_id bigint references st_restaurants(id);
update st_requests r set restaurant_id = s.restaurant_id from st_staff s where s.id = r.created_by and r.restaurant_id is null;
alter table st_requests alter column restaurant_id set not null;
create index if not exists st_requests_rest_created on st_requests (restaurant_id, created_at);
create index if not exists st_requests_rest_status on st_requests (restaurant_id, status);

-- Optional "Server visited in 5 min?" — one answer per request, not used for dispatch.
create table if not exists st_visit_checks (
  request_id  bigint primary key references st_requests(id),
  answer      text not null check (answer in ('yes','no','10+')),
  recorded_by bigint not null references st_staff(id),
  recorded_at timestamptz not null default now()
);

-- The owner account(s): not staff of any restaurant, no dashboards. Created in the SQL editor with st_owner_setup.
create table if not exists st_owners (
  id         bigint generated always as identity primary key,
  name       text not null,
  pass_hash  text not null,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists st_owners_name on st_owners (lower(name));
create table if not exists st_owner_sessions (
  token      text primary key,
  owner_id   bigint not null references st_owners(id),
  created_at timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at   timestamptz
);
-- What the owner changed, and when.
create table if not exists st_owner_log (
  id            bigint generated always as identity primary key,
  at            timestamptz not null default now(),
  owner_id      bigint not null references st_owners(id),
  restaurant_id bigint references st_restaurants(id),
  action        text not null,
  detail        jsonb not null default '{}'
);
create index if not exists st_owner_log_at on st_owner_log (at);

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
alter table st_restaurants    enable row level security;
alter table st_owners         enable row level security;
alter table st_owner_sessions enable row level security;
alter table st_owner_log      enable row level security;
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

-- A random setup code like K7QM-29XD (no 0/O/1/I so it reads easily over the phone).
create or replace function st_new_setup_code() returns text
language plpgsql volatile set search_path = public, extensions as $$
declare abc text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; c text; b bytea;
begin
  loop
    b := gen_random_bytes(8); c := '';
    for i in 0..7 loop c := c || substr(abc, 1 + (get_byte(b, i) % 32), 1); if i = 3 then c := c || '-'; end if; end loop;
    exit when not exists (select 1 from st_restaurants where setup_code = c);
  end loop;
  return c;
end $$;
-- what a person typed → the stored form (case, spaces and dashes don't matter)
create or replace function st_norm_setup_code(p text) returns text language sql immutable as $$
  select case when length(x) = 8 then left(x, 4) || '-' || right(x, 4) else x end
  from (select upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')) as x) t;
$$;

-- Is this restaurant code free (not used now or before by another restaurant, and not a reserved word)?
create or replace function st_code_free(p_code text, p_except bigint default null) returns boolean
language sql stable set search_path = public as $$
  select p_code not in ('demo', 'admin', 'signup', 'owner', 'servtek')
    and not exists (select 1 from st_restaurants where id is distinct from p_except and (code = p_code or p_code = any (old_codes)));
$$;
-- A random restaurant code like k7qm2x: 6 lowercase letters and numbers, without look-alikes (0/o, 1/l/i), never used before.
drop function if exists st_code_from_name(text);
-- New restaurant codes: st-<number>-<zip>, e.g. st-4821-11216. The zip is the restaurant's (or the one at the end of its address).
create or replace function st_zip_of(p_zip text, p_address text) returns text
language sql immutable as $$
  select coalesce(substring(trim(coalesce(p_zip, '')) from '^([0-9]{5})'), substring(coalesce(p_address, '') from '([0-9]{5})(?:-[0-9]{4})?\s*$'))
$$;

drop function if exists st_new_restaurant_code();
create or replace function st_new_restaurant_code(p_zip text) returns text
language plpgsql volatile set search_path = public, extensions as $$
declare z text := st_zip_of(p_zip, null); c text; tries int := 0;
begin
  if z is null then perform st_err('ST400', 'Enter the restaurant’s 5-digit zip code'); end if;
  loop
    c := 'st-' || (case when tries < 50 then 1000 + floor(random() * 9000) else 10000 + floor(random() * 90000) end)::int::text || '-' || z;
    exit when st_code_free(c);
    tries := tries + 1;
    if tries > 200 then perform st_err('ST429', 'Couldn’t find a free code. Try again.'); end if;
  end loop;
  return c;
end $$;

create or replace function st_setting_int(k text, dflt int) returns int
language sql stable as $$ select coalesce((select (value #>> '{}')::int from st_settings where key = k), dflt) $$;

-- Returns the session's staff member, or raises ST401 / ST403.
drop function if exists st_auth(text, text[]);
create or replace function st_auth(p_token text, p_roles text[] default null)
returns table (staff_id bigint, display_name text, role text, side text, demo boolean, rid bigint, owner boolean)
language plpgsql security definer set search_path = public, extensions as $$
declare r record;
begin
  select s.id as staff_id, s.display_name, ss.role, ss.side, s.is_demo as demo, s.restaurant_id as rid, s.is_owner as owner into r
  from st_sessions ss join st_staff s on s.id = ss.staff_id join st_restaurants rr on rr.id = s.restaurant_id
  where ss.token = p_token and ss.ended_at is null and ss.expires_at > now() and s.active and rr.active;
  if not found then perform st_err('ST401', 'Not logged in'); end if;
  if p_roles is not null and not (coalesce(r.role, '') = any (p_roles)) then perform st_err('ST403', 'Not allowed for your role'); end if;
  return query select r.staff_id, r.display_name, r.role, r.side, r.demo, r.rid, r.owner;
end $$;

create or replace function st_request_json(r st_requests) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(r) - 'client_key' || jsonb_build_object(
    'created_by_name', (select display_name from st_staff where id = r.created_by),
    'nudged_by_name', (select display_name from st_staff where id = r.nudged_by),
    'dispatched_by_name', (select display_name from st_staff where id = r.dispatched_by),
    'edited_by_name', (select display_name from st_staff where id = r.edited_by));
$$;

-- Escalate open requests past the overdue threshold with no DISPATCH or DONE.
create or replace function st_sweep() returns void
language sql security definer set search_path = public as $$
  update st_requests set status = 'escalated', escalated_at = now()
  where status = 'open' and created_at <= now() - make_interval(mins => st_setting_int('overdue_minutes', 3));
$$;

-- Sides with a bartender iPad checked in within the last 20 seconds, in one restaurant.
drop function if exists st_staffed_sides();
drop function if exists st_staffed_sides(boolean);
create or replace function st_staffed_sides(p_rid bigint) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct ss.side), '{}') from st_sessions ss join st_staff s on s.id = ss.staff_id
  where ss.role = 'bartender' and s.active and s.restaurant_id = p_rid and ss.side is not null and ss.ended_at is null
    and ss.expires_at > now() and ss.last_seen > now() - interval '20 seconds';
$$;

-- Who is on each bar side right now: {"window": ["Alex"], "left": ["Sam"]} (same 20-second rule as staffed sides).
drop function if exists st_bartenders_by_side();
drop function if exists st_bartenders_by_side(boolean);
create or replace function st_bartenders_by_side(p_rid bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(side, names), '{}') from (
    select ss.side, jsonb_agg(distinct s.display_name) as names
    from st_sessions ss join st_staff s on s.id = ss.staff_id
    where ss.role = 'bartender' and s.active and s.restaurant_id = p_rid and ss.side is not null and ss.ended_at is null
      and ss.expires_at > now() and ss.last_seen > now() - interval '20 seconds'
    group by ss.side) q;
$$;

-- Who is on which dashboard right now (device checked in within 2 minutes), for the manager:
-- {"busser": ["Ana"], "runner": ["Ben"], "host": ["Cy"], "bartender:window": ["Dee"], "bartender:left": ["Eli"], "manager": [...]}
drop function if exists st_on_duty(boolean);
create or replace function st_on_duty(p_rid bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(k, names), '{}') from (
    select case when ss.role = 'bartender' then 'bartender:' || coalesce(ss.side, '') else ss.role end as k,
           jsonb_agg(distinct s.display_name) as names
    from st_sessions ss join st_staff s on s.id = ss.staff_id
    where ss.role is not null and s.active and s.restaurant_id = p_rid and ss.ended_at is null
      and ss.expires_at > now() and ss.last_seen > now() - interval '2 minutes'
    group by 1) q;
$$;

-- ---------- login ----------
create or replace function st_allowed_dashboards(d text[]) returns text[]
language sql immutable as $$
  -- alphabetical, manager last
  select case when 'manager' = any (d) then array['bartender','busser','host','runner','manager']
         else array(select x from unnest(array['bartender','busser','host','runner','manager']) x where x = any (d)) end;
$$;

create or replace function st_user_json(p_staff bigint, p_role text, p_side text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', s.id, 'display_name', s.display_name,
    'role', p_role, 'side', p_side, 'dashboards', to_jsonb(st_allowed_dashboards(s.dashboards)), 'demo', s.is_demo,
    'phone', s.phone, 'email', s.email,
    'restaurant', jsonb_build_object('code', r.code, 'name', r.name))
  from st_staff s join st_restaurants r on r.id = s.restaurant_id where s.id = p_staff;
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

-- PIN-only login. p_restaurant is the restaurant this device remembers. A device that doesn't know its restaurant yet
-- sends none: a PIN used at only one restaurant logs in (and the device remembers it); a PIN used at more than one
-- returns {error: 'ST_RESTAURANT'} so the device asks for the restaurant code.
-- Returns {token, user} on success, or {error, message} for a wrong PIN, a turned-off restaurant, or a bar iPad that
-- still needs its side ({error: 'ST_SIDE', sides}).
-- Someone with one dashboard goes straight to it; with several, user.role is null until st_switch picks one.
drop function if exists st_login(text,text);
create or replace function st_login(p_restaurant text, p_pin text, p_side text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare s st_staff; tok text; hrs int := st_setting_int('session_hours', 12); allowed text[]; role_ text; side_ text; rid bigint;
  pin text := trim(coalesce(p_pin, '')); k text := st_pin_key(lower(trim(coalesce(p_pin, '')))); ck text := st_client_key();
  n int; places int; code_ text := nullif(lower(trim(coalesce(p_restaurant, ''))), '');
begin
  if (select count(*) from st_login_failures where username = ck and failed_at > now() - interval '5 minutes') >= 20 then
    perform st_err('ST429', 'Too many wrong PINs. Wait 5 minutes or ask a manager.');
  end if;
  if code_ is not null then
    select id into rid from st_restaurants where code = code_ or code_ = any (old_codes) order by (code = code_) desc limit 1;
    if rid is null then
      insert into st_login_failures (username) values (ck);
      return jsonb_build_object('error', 'ST404', 'message', 'Unknown restaurant code');
    end if;
  end if;
  if pin ~ '^\d{4,8}$' then
    -- people added before PIN-only login: check their PIN once, then store the lookup key
    begin
      update st_staff set pin_key = k where pin_key is null and active and (rid is null or restaurant_id = rid) and pin_hash = crypt(pin, pin_hash);
    exception when unique_violation then
      perform st_err('ST409', 'Two people share this PIN. A manager needs to change one of them.');
    end;
  end if;
  select count(*), count(distinct restaurant_id) into n, places from st_staff where pin_key = k and active and (rid is null or restaurant_id = rid);
  if places > 1 then
    insert into st_login_failures (username) values (ck);
    return jsonb_build_object('error', 'ST_RESTAURANT', 'message', 'Enter your restaurant code once on this device');
  end if;
  if n > 1 then perform st_err('ST409', 'Two people share this PIN. A manager needs to change one of them.'); end if;
  select * into s from st_staff where pin_key = k and active and (rid is null or restaurant_id = rid);
  if s.id is null then
    -- Returned, not raised: raising would roll back this failure record and the lockout would never trigger.
    insert into st_login_failures (username) values (ck);
    return jsonb_build_object('error', 'ST401', 'message', 'Wrong PIN');
  end if;
  if not (select active from st_restaurants where id = s.restaurant_id) then
    return jsonb_build_object('error', 'ST403', 'message', 'ServTek is turned off for this restaurant');
  end if;
  allowed := st_allowed_dashboards(s.dashboards);
  if cardinality(allowed) = 0 then perform st_err('ST403', 'No dashboards are turned on for you. Ask a manager.'); end if;
  if cardinality(allowed) = 1 then role_ := allowed[1]; end if;
  if role_ = 'bartender' then
    if coalesce(p_side, '') = '' then
      return jsonb_build_object('error', 'ST_SIDE', 'message', 'Pick the bar side for this iPad',
        'sides', (select floor->'sides' from st_restaurants where id = s.restaurant_id));
    end if;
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
--   runner:    the requests they sent to the host or logged, + what the host needs brought (run)
--   host:      requests sent to the host + what the host asked runners to bring
--   manager:   everything
create or replace function st_queue(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; staffed text[]; reqs jsonb; covering text[] := '{}'; all_sides text[];
begin
  select * into a from st_auth(p_token);
  update st_sessions set last_seen = now() where token = p_token;
  perform st_sweep();
  staffed := st_staffed_sides(a.rid);
  select coalesce(jsonb_agg(st_request_json(r) || jsonb_build_object(
           'overdue', now() - r.created_at > make_interval(mins => st_setting_int('overdue_minutes', 3)))
           order by r.created_at, r.id), '[]')
    into reqs
  from st_requests r where r.status in ('open', 'escalated', 'dispatched') and r.restaurant_id = a.rid;

  if a.role = 'bartender' then
    select coalesce(array_agg(distinct x), '{}') into all_sides from (
      select side as x from st_requests where status in ('open','escalated','dispatched') and target_role = 'bartender' and restaurant_id = a.rid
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
    select coalesce(jsonb_agg(e), '[]') into reqs from jsonb_array_elements(reqs) e
      where (e->>'created_by')::bigint = a.staff_id or e->>'target_role' = 'run';
  elsif a.role = 'host' then
    select coalesce(jsonb_agg(e), '[]') into reqs from jsonb_array_elements(reqs) e
      where e->>'target_role' in ('host', 'run') or (e->>'target_role' = 'busser' and (e->>'created_by')::bigint = a.staff_id);
  elsif a.role is distinct from 'manager' then
    reqs := '[]'; -- no dashboard picked yet: nothing
  end if;

  return jsonb_build_object('type', 'snapshot', 'server_now', now(), 'requests', reqs,
    'staffed_sides', to_jsonb(staffed), 'bartenders', st_bartenders_by_side(a.rid), 'side', a.side, 'covering_sides', to_jsonb(covering),
    'on_duty', case when a.role = 'manager' then st_on_duty(a.rid) end,
    'overdue_minutes', st_setting_int('overdue_minutes', 3));
end $$;

-- ---------- request actions ----------
drop function if exists st_create_request(text,text,text,text,text,text,text,text);
drop function if exists st_create_request(text,text,text,text,text,text,int,text,text);

-- Busser → bartender (p_target 'bartender': a drink for one bar side, no section)
-- Runner → host      (p_target 'host': a section request; p_side is that section's side, for reports)
-- Runner, self       (p_target 'runner': same as host, but the runner handles it; only tracked)
-- Host → runner      (p_target 'run': bring something to the host stand; no section or side needed)
create or replace function st_create_request(p_token text, p_target text, p_section text, p_seat text, p_side text,
  p_item_type text, p_item_text text, p_quantity int default 1, p_transcript_raw text default null, p_client_key text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a record; r st_requests; txt text := left(trim(coalesce(p_item_text, '')), 200); sec text := nullif(trim(coalesce(p_section, '')), '');
  seat_ text := nullif(trim(coalesce(p_seat, '')), '');
begin
  select * into a from st_auth(p_token, array['busser','runner','host','manager']);
  if p_target = 'run' then
    if a.role not in ('host','manager') then perform st_err('ST403', 'Only the host asks runners to bring things'); end if;
    if p_item_type not in ('condiment','plates','boxes','napkins','utensils','food','drink','other') then perform st_err('ST400', 'Unknown item type'); end if;
    if length(sec) > 40 or length(seat_) > 20 then perform st_err('ST400', 'Section or seat name is too long'); end if;
  elsif p_target = 'bartender' then
    if a.role not in ('busser','manager') then perform st_err('ST403', 'Only the busser sends drinks to the bar'); end if;
    if p_item_type <> 'drink' then perform st_err('ST400', 'Requests to the bar are drinks'); end if;
    sec := null; seat_ := null;
  elsif p_target = 'busser' then
    -- runner or host: a table needs bussing (a specific table is required)
    if a.role not in ('runner','host','manager') then perform st_err('ST403', 'Only runners and the host ask for a table to be bussed'); end if;
    if p_item_type <> 'bus' then perform st_err('ST400', 'Unknown item type'); end if;
    if sec is null or length(sec) > 40 then perform st_err('ST400', 'Pick a section'); end if;
    if seat_ is null and exists (select 1 from st_restaurants x, jsonb_array_elements(x.floor->'sections') s0
        where x.id = a.rid and s0->>'id' = sec and jsonb_array_length(coalesce(s0->'seat_list', '[]')) > 0) then
      perform st_err('ST400', 'Pick the table');
    end if;
    if length(seat_) > 20 then perform st_err('ST400', 'Seat name is too long'); end if;
    txt := 'Bus table'; p_side := null;
  elsif p_target in ('host', 'runner') then
    if p_target = 'host' and a.role not in ('runner','manager') then perform st_err('ST403', 'Only runners send requests to the host'); end if;
    if p_target = 'runner' and a.role <> 'runner' then perform st_err('ST403', 'Only runners log requests they handle themselves'); end if;
    if sec is null or length(sec) > 40 then perform st_err('ST400', 'Pick a section'); end if;
    if length(seat_) > 20 then perform st_err('ST400', 'Seat name is too long'); end if;
    if p_item_type not in ('drink','food','napkins','utensils','check','other') then perform st_err('ST400', 'Unknown item type'); end if;
  else
    perform st_err('ST400', 'Unknown destination');
  end if;
  if p_target not in ('run', 'busser') and (coalesce(trim(p_side), '') = '' or length(p_side) > 40) then perform st_err('ST400', 'Pick a side'); end if;
  if length(p_side) > 40 then perform st_err('ST400', 'Side name is too long'); end if;
  if txt = '' then perform st_err('ST400', 'Item text is empty'); end if;
  if coalesce(p_quantity, 1) not between 1 and 99 then perform st_err('ST400', 'Quantity must be 1–99'); end if;
  if p_client_key is not null then
    select * into r from st_requests where client_key = left(p_client_key, 64) and restaurant_id = a.rid;
    if found then return jsonb_build_object('request', st_request_json(r), 'duplicate', true); end if;
  end if;
  insert into st_requests (target_role, section, seat, side, item_type, item_text, quantity, transcript_raw, created_by, client_key, demo, restaurant_id)
    values (p_target, sec, seat_, nullif(trim(coalesce(p_side, '')), ''), p_item_type, txt, coalesce(p_quantity, 1), left(p_transcript_raw, 1000), a.staff_id, left(p_client_key, 64), a.demo, a.rid)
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
  if p_client_key is not null and exists (select 1 from st_requests where client_key = left(p_client_key, 56) || ':0' and restaurant_id = a.rid) then
    select coalesce(jsonb_agg(st_request_json(x) order by x.id), '[]') into out from st_requests x
      where x.client_key like left(p_client_key, 56) || ':%' and x.restaurant_id = a.rid;
    return jsonb_build_object('requests', out, 'duplicate', true);
  end if;
  for it in select * from jsonb_array_elements(p_items) loop
    txt := left(trim(coalesce(it->>'item_text', '')), 200);
    qty := coalesce((it->>'quantity')::int, 1);
    if txt = '' then perform st_err('ST400', 'An item is empty'); end if;
    if qty not between 1 and 99 then perform st_err('ST400', 'Quantity must be 1–99'); end if;
    key := case when p_client_key is null then null else left(p_client_key, 56) || ':' || i end;
    insert into st_requests (target_role, section, side, item_type, item_text, quantity, transcript_raw, created_by, client_key, demo, restaurant_id)
      values ('busser', null, side_, 'supply', txt, qty, case when i = 0 then left(p_transcript_raw, 1000) end, a.staff_id, key, a.demo, a.rid)
      returning * into r;
    out := out || jsonb_build_array(st_request_json(r));
    i := i + 1;
  end loop;
  return jsonb_build_object('requests', out, 'duplicate', false, 'undo_ms', 10000);
exception when invalid_text_representation then
  perform st_err('ST400', 'Quantity must be a number'); return null;
end $$;

drop function if exists st_active_request(bigint);
drop function if exists st_active_request(bigint, boolean);
create or replace function st_active_request(p_id bigint, p_rid bigint) returns st_requests
language plpgsql security definer set search_path = public as $$
declare r st_requests;
begin
  select * into r from st_requests where id = p_id and restaurant_id = p_rid for update;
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
  r := st_active_request(p_id, a.rid);
  ok := a.role = 'manager' or r.created_by = a.staff_id
     or (r.target_role = 'bartender' and a.role = 'bartender' and (r.side = a.side or not (r.side = any (st_staffed_sides(a.rid)))))
     or (r.target_role = 'busser' and a.role = 'busser')
     or (r.target_role = 'busser' and a.role = 'bartender' and r.side = a.side)
     or (r.target_role = 'host' and a.role = 'host')
     or (r.target_role = 'run' and a.role in ('runner', 'host'));
  if not ok then perform st_err('ST403', 'This request isn’t yours to complete'); end if;
  update st_requests set status = 'done', completed_at = now(), completed_by = a.staff_id where id = p_id returning * into r;
  return jsonb_build_object('request', st_request_json(r));
end $$;

-- DISPATCH: the host calls a server over for a runner request, or a runner taps "on my way" for a host request (keeps the first time).
create or replace function st_dispatch(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; r st_requests;
begin
  select * into a from st_auth(p_token, array['host','runner','manager']);
  r := st_active_request(p_id, a.rid);
  if r.target_role = 'host' then
    if a.role = 'runner' then perform st_err('ST403', 'The host dispatches these'); end if;
  elsif r.target_role = 'run' then
    if a.role = 'host' then perform st_err('ST403', 'A runner takes these'); end if;
  else
    perform st_err('ST400', 'Only requests for the host or a runner are dispatched');
  end if;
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
  r := st_active_request(p_id, a.rid);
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
  r := st_active_request(p_id, a.rid);
  if a.role <> 'manager' then
    if r.created_by <> a.staff_id then perform st_err('ST403', 'Only the sender can undo'); end if;
    if now() - r.created_at > interval '10 seconds' then perform st_err('ST409', 'Too late to undo'); end if;
    if r.dispatched_at is not null then perform st_err('ST409', 'Already dispatched'); end if;
  end if;
  update st_requests set status = 'cancelled', cancelled_at = now(), cancelled_by = a.staff_id where id = p_id returning * into r;
  return jsonb_build_object('request', st_request_json(r));
end $$;

-- EDIT (manager): fix an open request's item, quantity, and (runner/host/run requests) section and seat.
create or replace function st_edit_request(p_token text, p_id bigint, p_item_text text, p_quantity int,
  p_section text default null, p_seat text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; r st_requests; txt text := left(trim(coalesce(p_item_text, '')), 200);
  sec text := nullif(trim(coalesce(p_section, '')), ''); seat_ text := nullif(trim(coalesce(p_seat, '')), '');
begin
  select * into a from st_auth(p_token, array['manager']);
  r := st_active_request(p_id, a.rid);
  if txt = '' then perform st_err('ST400', 'Item text is empty'); end if;
  if coalesce(p_quantity, 1) not between 1 and 99 then perform st_err('ST400', 'Quantity must be 1–99'); end if;
  if r.target_role in ('host','runner','run') then
    if r.target_role <> 'run' and sec is null then perform st_err('ST400', 'Pick a section'); end if;
    if length(sec) > 40 or length(seat_) > 20 then perform st_err('ST400', 'Section or seat name is too long'); end if;
  else
    sec := r.section; seat_ := r.seat;
  end if;
  if txt is distinct from r.item_text or coalesce(p_quantity, 1) is distinct from r.quantity
     or sec is distinct from r.section or seat_ is distinct from r.seat then
    update st_requests set item_text = txt, quantity = coalesce(p_quantity, 1), section = sec, seat = seat_,
      edited_at = now(), edited_by = a.staff_id where id = p_id returning * into r;
  end if;
  return jsonb_build_object('request', st_request_json(r));
end $$;

-- MY PROFILE: anyone changes their own name, phone and email (phone and email optional; empty clears them).
create or replace function st_update_profile(p_token text, p_name text, p_phone text default null, p_email text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; nm text := left(trim(coalesce(p_name, '')), 40); ph text := nullif(trim(coalesce(p_phone, '')), '');
  em text := nullif(lower(trim(coalesce(p_email, ''))), '');
begin
  select * into a from st_auth(p_token);
  if a.demo then perform st_err('ST403', 'The demo can’t change its profile'); end if;
  if nm = '' then perform st_err('ST400', 'Enter your name'); end if;
  if ph is not null and (length(ph) > 30 or ph !~ '^[0-9+() .-]{7,30}$') then perform st_err('ST400', 'Enter a phone number (digits, spaces, + - ( ) only)'); end if;
  if em is not null and (length(em) > 120 or em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then perform st_err('ST400', 'Enter an email like name@example.com'); end if;
  update st_staff set display_name = nm, phone = ph, email = em where id = a.staff_id;
  return jsonb_build_object('user', st_user_json(a.staff_id, a.role, a.side));
end $$;

create or replace function st_set_visit_check(p_token text, p_id bigint, p_answer text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token, array['host','manager']);
  if not exists (select 1 from st_requests where id = p_id and restaurant_id = a.rid) then perform st_err('ST404', 'Request not found'); end if;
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
create or replace function st_requests_core(p_rid bigint, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p_to - p_from > interval '4 days' then perform st_err('ST400', 'Range too large'); end if;
  return (select coalesce(jsonb_agg(st_request_json(r) || jsonb_build_object(
      'created_by_role', case r.target_role when 'bartender' then 'busser' when 'host' then 'runner' when 'runner' then 'runner' when 'run' then 'host' else 'bartender' end,
      'dispatched_by_name', (select display_name from st_staff where id = r.dispatched_by),
      'completed_by_name', (select display_name from st_staff where id = r.completed_by),
      'cancelled_by_name', (select display_name from st_staff where id = r.cancelled_by),
      'visit_check', (select answer from st_visit_checks v where v.request_id = r.id))
    order by r.created_at, r.id), '[]')
    from st_requests r where r.created_at >= p_from and r.created_at < p_to and r.restaurant_id = p_rid);
end $$;
create or replace function st_requests_between(p_token text, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token, array['manager']);
  return st_requests_core(a.rid, p_from, p_to);
end $$;

-- Toast reconciliation was removed; the old st_toast_counts table is left as is (unused).
drop function if exists st_set_toast_count(text,date,text,text,int);
drop function if exists st_toast_counts(text,date);

-- ---------- staff management (manager) ----------
create or replace function st_staff_list_core(p_rid bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  -- only this restaurant's staff (the demo restaurant has only the demo account)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'display_name', display_name,
            'role', role, 'dashboards', to_jsonb(dashboards), 'active', active)
            order by active desc, ('manager' = any (dashboards)) desc, lower(display_name)), '[]') from st_staff where restaurant_id = p_rid;
$$;
create or replace function st_staff_list(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token, array['manager']);
  return st_staff_list_core(a.rid);
end $$;

-- TEAM: everyone logged in sees their restaurant's active staff with the phone and email each person added.
create or replace function st_team(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token);
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'display_name', display_name,
            'dashboards', to_jsonb(st_allowed_dashboards(dashboards)), 'phone', phone, 'email', email, 'me', id = a.staff_id)
            order by ('manager' = any (dashboards)) desc, lower(display_name)), '[]')
          from st_staff where restaurant_id = a.rid and active);
end $$;

-- PIN rules: 4–8 digits for everyone; unique per person within the restaurant.
drop function if exists st_check_pin(text, boolean, bigint);
create or replace function st_check_pin(p_pin text, p_manager boolean, p_except bigint, p_rid bigint) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_pin !~ '^\d{4,8}$' then perform st_err('ST400', 'PIN must be 4–8 digits'); end if;
  -- "already used" tells whether a PIN exists, so setting PINs is held to the same pace as wrong logins (20 per 5 minutes per device).
  if (select count(*) from st_login_failures where username = 'pin:' || st_client_key() and failed_at > now() - interval '5 minutes') >= 20 then
    perform st_err('ST429', 'Too many PIN changes. Wait 5 minutes.');
  end if;
  if exists (select 1 from st_staff where active and restaurant_id = p_rid and id is distinct from p_except
               and (pin_key = st_pin_key(p_pin) or (pin_key is null and pin_hash = crypt(p_pin, pin_hash)))) then
    perform st_err('ST400', 'That PIN is already used by someone. Pick another.');
  end if;
  insert into st_login_failures (username) values ('pin:' || st_client_key());
end $$;

-- GENERATE PIN (managers, admin → staff): a random 4-digit PIN nobody at this restaurant uses, skipping easy ones
-- (all one digit, runs like 1234 / 4321, 1212-style repeats).
create or replace function st_suggest_pin(p_token text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare a record; c text; i int;
begin
  select * into a from st_auth(p_token, array['manager']);
  for i in 1..80 loop
    c := lpad((floor(random() * 10000))::int::text, 4, '0');
    continue when c ~ '^(\d)\1{3}$' or c in ('0123','1234','2345','3456','4567','5678','6789','9876','8765','7654','6543','5432','4321','3210')
      or substr(c, 1, 2) = substr(c, 3, 2);
    if not exists (select 1 from st_staff where active and restaurant_id = a.rid
                   and (pin_key = st_pin_key(c) or (pin_key is null and pin_hash = crypt(c, pin_hash)))) then
      return c;
    end if;
  end loop;
  perform st_err('ST409', 'Couldn’t find a free PIN. Type one instead.');
end $$;

drop function if exists st_staff_save(text,bigint,text,text,text[],text,boolean);
drop function if exists st_staff_save(text,bigint,text,text,text,text,boolean);
-- Add a person (p_id null) or update one. p_dashboards = the dashboards they may open. p_pin null = keep the current PIN.
-- p_actor = the manager making the change (they can't turn off themselves); null for the owner.
create or replace function st_staff_save_core(p_rid bigint, p_actor bigint, p_id bigint, p_display_name text,
  p_dashboards text[], p_pin text, p_active boolean) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare nm text := left(trim(coalesce(p_display_name, '')), 40); d text[]; old st_staff; pin text := nullif(trim(coalesce(p_pin, '')), '');
begin
  d := array(select x from unnest(array['manager','bartender','host','runner','busser']) x where x = any (coalesce(p_dashboards, '{}')));
  if nm = '' then perform st_err('ST400', 'Enter a name'); end if;
  if cardinality(d) = 0 then perform st_err('ST400', 'Turn on at least one dashboard'); end if;
  if cardinality(d) <> cardinality(array(select distinct x from unnest(coalesce(p_dashboards, '{}')) x)) then
    perform st_err('ST400', 'Unknown dashboard');
  end if;
  if p_id = p_actor and (not coalesce(p_active, true) or not ('manager' = any (d))) then
    perform st_err('ST400', 'You can’t turn off your own login or your own manager access');
  end if;
  if p_id is null then
    if pin is null then perform st_err('ST400', 'A new person needs a PIN'); end if;
    perform st_check_pin(pin, 'manager' = any (d), null, p_rid);
    insert into st_staff (display_name, role, dashboards, pin_hash, pin_key, active, restaurant_id)
      values (nm, d[1], d, crypt(pin, gen_salt('bf')), st_pin_key(pin), coalesce(p_active, true), p_rid);
  else
    select * into old from st_staff where id = p_id and restaurant_id = p_rid and not is_demo;
    if not found then perform st_err('ST404', 'No such person'); end if;
    if pin is not null then perform st_check_pin(pin, 'manager' = any (d), p_id, p_rid); end if;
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
end $$;
create or replace function st_staff_save(p_token text, p_id bigint, p_display_name text,
  p_dashboards text[], p_pin text, p_active boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare a record;
begin
  select * into a from st_auth(p_token, array['manager']);
  if a.demo then perform st_err('ST403', 'The demo account can’t change staff'); end if;
  perform st_staff_save_core(a.rid, a.staff_id, p_id, p_display_name, p_dashboards, p_pin, p_active);
  return st_staff_list_core(a.rid);
end $$;

create or replace function st_check_pin_free(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare k text; rid bigint;
begin
  select pin_key, restaurant_id into k, rid from st_staff where id = p_id;
  if k is null then perform st_err('ST400', 'Set a new PIN to turn this login back on'); end if;
  if exists (select 1 from st_staff where active and restaurant_id = rid and pin_key = k and id <> p_id) then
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
  perform st_check_pin(pin, 'manager' = any (s.dashboards), s.id, a.rid);
  update st_staff set pin_hash = crypt(pin, gen_salt('bf')), pin_key = st_pin_key(pin) where id = s.id;
  update st_sessions set ended_at = now() where staff_id = s.id and ended_at is null and token <> p_token;
  return jsonb_build_object('ok', true);
end $$;

-- First manager of a restaurant that has no staff yet. Run in the SQL editor, e.g.
--   select st_bootstrap_manager('rays', 'Your Name', '1234');   (PIN: 4–8 digits)
-- (Easier: the owner adds a restaurant's first manager on admin.html.)
drop function if exists st_bootstrap_manager(text,text);
drop function if exists st_bootstrap_manager(text,text,text);
create or replace function st_bootstrap_manager(p_restaurant text, p_display_name text, p_pin text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare rid bigint;
begin
  select id into rid from st_restaurants where code = lower(trim(coalesce(p_restaurant, '')));
  if rid is null then perform st_err('ST404', 'No restaurant with that code'); end if;
  if exists (select 1 from st_staff where restaurant_id = rid and not is_demo) then
    perform st_err('ST409', 'This restaurant already has staff. Use the Staff tab.');
  end if;
  if p_pin !~ '^\d{4,8}$' then perform st_err('ST400', 'PINs must be 4–8 digits'); end if;
  if coalesce(trim(p_display_name), '') = '' then perform st_err('ST400', 'Enter a name'); end if;
  perform st_check_pin(p_pin, true, null, rid);
  insert into st_staff (display_name, role, dashboards, pin_hash, pin_key, restaurant_id)
    values (left(trim(p_display_name), 40), 'manager', array['manager'], crypt(p_pin, gen_salt('bf')), st_pin_key(p_pin), rid);
  update st_restaurants set setup_code = null where id = rid; -- set up now: the sign-up guide can't replace its floor
  return 'Manager created. Log in to ServTek with the restaurant code and your PIN.';
end $$;

-- Sign-up with a setup code: the owner adds a restaurant on the owner screen and gives its manager the one-time setup code.
-- st_signup_check(code) → {code, name, timezone} so the page can show the restaurant (wrong codes count as failed logins).
drop function if exists st_signup(text,text,text,text[],text[],jsonb,text);
drop function if exists st_signup(text,text,text,text,text[],text[],jsonb,text);
create or replace function st_signup_check(p_setup text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ck text := st_client_key(); r st_restaurants;
begin
  if (select count(*) from st_login_failures where username = ck and failed_at > now() - interval '5 minutes') >= 20 then
    perform st_err('ST429', 'Too many wrong codes. Wait 5 minutes.');
  end if;
  select * into r from st_restaurants where setup_code = st_norm_setup_code(p_setup) and not is_demo;
  if r.id is null then
    insert into st_login_failures (username) values (ck);
    return jsonb_build_object('error', 'ST404', 'message', 'That setup code isn’t right. Check it with whoever gave it to you.');
  end if;
  if not r.active then return jsonb_build_object('error', 'ST403', 'message', 'This restaurant is turned off. Ask whoever gave you the code.'); end if;
  if exists (select 1 from st_staff where restaurant_id = r.id and not is_demo) then
    return jsonb_build_object('error', 'ST409', 'message', 'This restaurant is already set up. Log in with your PIN.');
  end if;
  return jsonb_build_object('code', r.code, 'name', r.name, 'timezone', r.floor->>'timezone', 'manager', r.invite_name, 'address', r.address);
end $$;

-- The manager sets up the restaurant: its name (as they want it shown), themselves, their tables and bar seats, and other areas.
-- p_tables / p_bar: their own table and bar seat names, e.g. {T1..T20} and {B1..B12} (the page expands ranges).
-- p_areas: other areas, [{name, kind: 'tables' | 'bar', count}]: an area of tables is served by the main bar; a bar area
-- is its own bar side (its own bartender iPad). Everything can be changed later in admin → floor.
-- The setup code works once. Returns {code, name, token, user}: the new manager is logged in.
create or replace function st_signup(p_setup text, p_restaurant text, p_address text, p_manager text, p_pin text, p_tables text[], p_bar text[],
  p_areas jsonb, p_timezone text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare nm text := left(regexp_replace(trim(coalesce(p_restaurant, '')), '\s+', ' ', 'g'), 60);
  mgr text := left(trim(coalesce(p_manager, '')), 40); chk jsonb; r st_restaurants;
  addr text := left(regexp_replace(trim(coalesce(p_address, '')), '\s+', ' ', 'g'), 160);
  base text; n int := 2; tz text := coalesce(nullif(trim(coalesce(p_timezone, '')), ''), 'America/New_York');
  sides jsonb := '{"bar": {"label": "MAIN BAR", "header": "Main bar"}}'; secs jsonb := '[]'; ids text[] := array['tables', 'bar'];
  a jsonb; aid text; alabel text; pre text; cnt int; seats jsonb; tables jsonb; bar jsonb; seat_text text;
begin
  chk := st_signup_check(p_setup);
  if chk ? 'error' then return chk; end if;
  select * into r from st_restaurants where code = chk->>'code' for update;
  if exists (select 1 from st_staff where restaurant_id = r.id and not is_demo) then
    perform st_err('ST409', 'This restaurant is already set up. Log in with your PIN.');
  end if;
  if length(nm) < 2 then perform st_err('ST400', 'Enter your restaurant’s name'); end if;
  if length(addr) < 8 or addr !~ '\d' then perform st_err('ST400', 'Enter your restaurant’s street address, city and state'); end if;
  if mgr = '' then perform st_err('ST400', 'Enter your name'); end if;
  if coalesce(p_pin, '') !~ '^\d{4,8}$' then perform st_err('ST400', 'Your PIN must be 4–8 digits'); end if;
  if not exists (select 1 from pg_timezone_names where name = tz) then perform st_err('ST400', 'Unknown time zone'); end if;
  -- your own tables and bar seats
  select coalesce(jsonb_agg(left(trim(t), 12)), '[]') into tables from unnest(coalesce(p_tables, '{}')) t where trim(t) <> '';
  select coalesce(jsonb_agg(left(trim(t), 12)), '[]') into bar from unnest(coalesce(p_bar, '{}')) t where trim(t) <> '';
  if jsonb_array_length(tables) = 0 and jsonb_array_length(bar) = 0 then
    perform st_err('ST400', 'Enter your table numbers or bar seats');
  end if;
  if jsonb_array_length(tables) > 0 then
    secs := secs || jsonb_build_array(jsonb_build_object('id', 'tables', 'label', 'TABLES', 'side', 'bar', 'seat_list', tables,
      'seats', case when jsonb_array_length(tables) > 2 then (tables->>0) || '–' || (tables->>-1) else (select string_agg(x, ', ') from jsonb_array_elements_text(tables) x) end));
  end if;
  if jsonb_array_length(bar) > 0 then
    secs := secs || jsonb_build_array(jsonb_build_object('id', 'bar', 'label', 'BAR', 'side', 'bar', 'seat_list', bar,
      'seats', case when jsonb_array_length(bar) > 2 then (bar->>0) || '–' || (bar->>-1) else (select string_agg(x, ', ') from jsonb_array_elements_text(bar) x) end));
  end if;
  -- other areas
  if jsonb_typeof(coalesce(p_areas, '[]')) <> 'array' or jsonb_array_length(coalesce(p_areas, '[]')) > 20 then
    perform st_err('ST400', 'At most 20 other areas');
  end if;
  for a in select * from jsonb_array_elements(coalesce(p_areas, '[]')) loop
    alabel := left(trim(coalesce(a->>'name', '')), 30);
    if alabel = '' then perform st_err('ST400', 'Each area needs a name'); end if;
    if coalesce(a->>'kind', '') not in ('tables', 'bar') then perform st_err('ST400', 'Pick tables or bar seats for ' || alabel); end if;
    if coalesce(a->>'count', '') !~ '^\d{1,2}$' or (a->>'count')::int not between 1 and 80 then
      perform st_err('ST400', 'How many tables or seats in ' || alabel || '? (1–80)');
    end if;
    cnt := (a->>'count')::int;
    aid := left(coalesce(nullif(trim(both '_' from regexp_replace(lower(alabel), '[^a-z0-9]+', '_', 'g')), ''), 'area'), 24);
    base := aid; n := 2;
    while aid = any (ids) loop aid := base || '_' || n; n := n + 1; end loop;
    ids := ids || aid;
    -- seat names: the area's initials and a number, e.g. Patio → P1, P2 …; Rooftop Bar → RB1 …
    pre := upper(left(coalesce((select string_agg(left(w, 1), '') from regexp_split_to_table(regexp_replace(alabel, '[^A-Za-z ]', '', 'g'), '\s+') w where w <> ''), ''), 3));
    select jsonb_agg(pre || i) into seats from generate_series(1, cnt) i;
    seat_text := case when cnt > 2 then pre || '1–' || pre || cnt else (select string_agg(x, ', ') from jsonb_array_elements_text(seats) x) end;
    if a->>'kind' = 'bar' then
      if (select count(*) from jsonb_object_keys(sides)) >= 6 then perform st_err('ST400', 'At most 5 other bar areas'); end if;
      sides := sides || jsonb_build_object(aid, jsonb_build_object('label', upper(alabel), 'header', alabel));
      secs := secs || jsonb_build_array(jsonb_build_object('id', aid, 'label', upper(alabel), 'side', aid, 'seat_list', seats, 'seats', seat_text));
    else
      secs := secs || jsonb_build_array(jsonb_build_object('id', aid, 'label', upper(alabel), 'side', 'bar', 'seat_list', seats, 'seats', seat_text));
    end if;
  end loop;
  perform st_floor_save_core(r.id, coalesce(r.floor, st_default_floor()) || jsonb_build_object('sides', sides, 'sections', secs, 'timezone', tz));
  update st_restaurants set name = nm, address = addr, setup_code = null where id = r.id;
  insert into st_staff (display_name, role, dashboards, pin_hash, pin_key, restaurant_id)
    values (mgr, 'manager', array['manager'], crypt(p_pin, gen_salt('bf')), st_pin_key(p_pin), r.id);
  return jsonb_build_object('code', r.code, 'name', nm) || st_login(r.code, p_pin, null);
end $$;

-- Owner: remember who is invited to set up a restaurant (their name and email). The owner screen then writes the
-- invitation email with the setup link (sent from the owner's own email app for now).
create or replace function st_owner_invite(p_token text, p_code text, p_name text, p_email text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare oid bigint := st_owner_auth(p_token); rid bigint := st_rid(p_code);
  nm text := left(trim(coalesce(p_name, '')), 40); em text := lower(trim(coalesce(p_email, '')));
begin
  if exists (select 1 from st_staff where restaurant_id = rid and not is_demo) then
    perform st_err('ST409', 'This restaurant is already set up. Add people under staff.');
  end if;
  if (select is_demo from st_restaurants where id = rid) then perform st_err('ST403', 'The demo has no setup code'); end if;
  if nm = '' then perform st_err('ST400', 'Enter the manager’s name'); end if;
  if em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(em) > 120 then perform st_err('ST400', 'Enter a real email address'); end if;
  update st_restaurants set invite_name = nm, invite_email = em, invited_at = now(),
    setup_code = coalesce(setup_code, st_new_setup_code()) where id = rid;
  perform st_owner_note(oid, rid, 'invited manager', jsonb_build_object('name', nm, 'email', em));
  return st_owner_restaurants(p_token);
end $$;

-- Owner: change a restaurant's code when it asks: p_new = the code it wants, or null for a new random one. The old code
-- keeps working on devices set up with it (they move to the new code at their next login) and is never given to another
-- restaurant.
create or replace function st_owner_restaurant_code(p_token text, p_code text, p_new text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token); rid bigint := st_rid(p_code); r st_restaurants;
  nc text := lower(trim(coalesce(p_new, '')));
begin
  select * into r from st_restaurants where id = rid;
  if r.is_demo then perform st_err('ST403', 'The demo’s code can’t change'); end if;
  if nc = '' then nc := st_new_restaurant_code(st_zip_of(r.zip, r.address)); end if;
  if nc = r.code then return st_owner_restaurants(p_token); end if;
  if nc !~ '^[a-z0-9][a-z0-9-]{1,29}$' then perform st_err('ST400', 'The code is 2–30 lowercase letters, numbers or dashes, e.g. rays'); end if;
  if not st_code_free(nc, rid) then perform st_err('ST409', 'That code is taken (or was used before). Pick another.'); end if;
  update st_restaurants set code = nc, old_codes = array(select distinct x from unnest(old_codes || r.code) x where x <> nc)
    where id = rid;
  perform st_owner_note(oid, rid, 'changed code', jsonb_build_object('from', r.code, 'to', nc));
  return st_owner_restaurants(p_token);
end $$;

-- Owner: a new setup code for a restaurant nobody works at yet (e.g. the old one was lost).
create or replace function st_owner_setup_code(p_token text, p_code text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare oid bigint := st_owner_auth(p_token); rid bigint := st_rid(p_code);
begin
  if exists (select 1 from st_staff where restaurant_id = rid and not is_demo) then
    perform st_err('ST409', 'This restaurant is already set up. Add people under staff.');
  end if;
  if (select is_demo from st_restaurants where id = rid) then perform st_err('ST403', 'The demo has no setup code'); end if;
  update st_restaurants set setup_code = st_new_setup_code() where id = rid;
  perform st_owner_note(oid, rid, 'new setup code');
  return st_owner_restaurants(p_token);
end $$;

-- ---------- guest wi-fi (shown to guests as a QR code) ----------
create or replace function st_wifi(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token);
  if a.demo then return '{"ssid": "Demo Guest WiFi", "password": "welcome2servtek", "security": "WPA"}'; end if;
  return coalesce((select wifi from st_restaurants where id = a.rid), '{}');
end $$;

create or replace function st_wifi_save_core(p_rid bigint, p_ssid text, p_password text, p_security text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ssid text := trim(coalesce(p_ssid, '')); pw text := coalesce(p_password, '');
  sec text := case when coalesce(p_password, '') = '' then 'nopass' else coalesce(nullif(p_security, ''), 'WPA') end;
begin
  if ssid = '' then update st_restaurants set wifi = '{}' where id = p_rid; return '{}'; end if;
  if length(ssid) > 32 then perform st_err('ST400', 'Wi-Fi names are at most 32 characters'); end if;
  if length(pw) > 63 then perform st_err('ST400', 'Wi-Fi passwords are at most 63 characters'); end if;
  if sec not in ('WPA', 'WEP', 'nopass') then perform st_err('ST400', 'Unknown wi-fi security'); end if;
  update st_restaurants set wifi = jsonb_build_object('ssid', ssid, 'password', pw, 'security', sec) where id = p_rid;
  return (select wifi from st_restaurants where id = p_rid);
end $$;
create or replace function st_wifi_save(p_token text, p_ssid text, p_password text, p_security text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token, array['manager']);
  if a.demo then perform st_err('ST403', 'The demo account can’t change the wi-fi'); end if;
  return st_wifi_save_core(a.rid, p_ssid, p_password, p_security);
end $$;

-- ---------- floor setup (per restaurant; managers edit it in Admin → floor) ----------
-- Everything the screens need about the floor: bar sides, sections with their tables / seats, supplies,
-- time zone, report hour blocks and when a night starts. Read by every logged-in screen.
create or replace function st_floor_core(p_rid bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select floor || jsonb_build_object('restaurant', jsonb_build_object('code', code, 'name', name)) from st_restaurants where id = p_rid;
$$;
create or replace function st_floor(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token);
  return st_floor_core(a.rid);
end $$;

create or replace function st_floor_save_core(p_rid bigint, p_floor jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare sd record; sec jsonb; ids text[] := '{}'; x jsonb; tz text; nr int; f jsonb; bl record;
begin
  if jsonb_typeof(p_floor) <> 'object' then perform st_err('ST400', 'Floor must be an object'); end if;
  -- bar sides
  if jsonb_typeof(p_floor->'sides') <> 'object' or (select count(*) from jsonb_object_keys(p_floor->'sides')) = 0 then
    perform st_err('ST400', 'Add at least one bar side');
  end if;
  if (select count(*) from jsonb_object_keys(p_floor->'sides')) > 6 then perform st_err('ST400', 'At most 6 bar sides'); end if;
  for sd in select key, value from jsonb_each(p_floor->'sides') loop
    if sd.key !~ '^[a-z0-9_]{1,30}$' then perform st_err('ST400', 'Bad side id'); end if;
    if coalesce(trim(sd.value->>'label'), '') = '' or length(sd.value->>'label') > 30 then
      perform st_err('ST400', 'Each bar side needs a name (up to 30 characters)');
    end if;
  end loop;
  -- sections
  if jsonb_typeof(p_floor->'sections') <> 'array' or jsonb_array_length(p_floor->'sections') = 0 then
    perform st_err('ST400', 'Add at least one section');
  end if;
  if jsonb_array_length(p_floor->'sections') > 30 then perform st_err('ST400', 'At most 30 sections'); end if;
  for sec in select * from jsonb_array_elements(p_floor->'sections') loop
    if coalesce(sec->>'id', '') !~ '^[a-z0-9_]{1,30}$' then perform st_err('ST400', 'Bad section id'); end if;
    if (sec->>'id') = any (ids) then perform st_err('ST400', 'Two sections have the same id'); end if;
    ids := ids || (sec->>'id');
    if coalesce(trim(sec->>'label'), '') = '' or length(sec->>'label') > 30 then
      perform st_err('ST400', 'Each section needs a name (up to 30 characters)');
    end if;
    if not (p_floor->'sides') ? coalesce(sec->>'side', '') then
      perform st_err('ST400', 'Section ' || (sec->>'label') || ' is on a bar side that doesn’t exist');
    end if;
    if jsonb_typeof(coalesce(sec->'seat_list', '[]')) <> 'array' or jsonb_array_length(coalesce(sec->'seat_list', '[]')) > 80 then
      perform st_err('ST400', 'At most 80 tables / seats per section');
    end if;
    for x in select * from jsonb_array_elements(coalesce(sec->'seat_list', '[]')) loop
      if jsonb_typeof(x) <> 'string' or trim(x #>> '{}') = '' or length(x #>> '{}') > 12 then
        perform st_err('ST400', 'Table / seat names are up to 12 characters');
      end if;
    end loop;
  end loop;
  -- supplies
  if jsonb_typeof(coalesce(p_floor->'supplies', '[]')) <> 'array' or jsonb_array_length(coalesce(p_floor->'supplies', '[]')) > 40 then
    perform st_err('ST400', 'At most 40 supplies');
  end if;
  for x in select * from jsonb_array_elements(coalesce(p_floor->'supplies', '[]')) loop
    if jsonb_typeof(x) <> 'string' or trim(x #>> '{}') = '' or length(x #>> '{}') > 40 then
      perform st_err('ST400', 'Supply names are up to 40 characters');
    end if;
  end loop;
  -- time zone, night start, hour blocks
  tz := coalesce(p_floor->>'timezone', 'America/New_York');
  if not exists (select 1 from pg_timezone_names where name = tz) then perform st_err('ST400', 'Unknown time zone'); end if;
  nr := coalesce((p_floor->>'night_rollover_hour')::int, 5);
  if nr not between 0 and 12 then perform st_err('ST400', 'The night starts between midnight and noon'); end if;
  if jsonb_typeof(coalesce(p_floor->'hour_blocks', '[]')) <> 'array' or jsonb_array_length(coalesce(p_floor->'hour_blocks', '[]')) > 12 then
    perform st_err('ST400', 'At most 12 hour blocks');
  end if;
  for x in select * from jsonb_array_elements(coalesce(p_floor->'hour_blocks', '[]')) loop
    if coalesce(x->>'start', '') !~ '^\d{2}:\d{2}$' or coalesce(x->>'end', '') !~ '^\d{2}:\d{2}$' or coalesce(trim(x->>'label'), '') = '' then
      perform st_err('ST400', 'Hour blocks need a name, a start and an end (HH:MM)');
    end if;
  end loop;
  -- quick-request buttons on the host and runner screens (managers edit them in admin → floor); absent = keep what's saved
  for bl in select * from jsonb_each(jsonb_build_object('host', coalesce(p_floor->'host_buttons', '[]'), 'runner', coalesce(p_floor->'runner_buttons', '[]'))) loop
    if jsonb_typeof(bl.value) <> 'array' or jsonb_array_length(bl.value) > 24 then perform st_err('ST400', 'At most 24 request buttons per screen'); end if;
    if exists (select 1 from jsonb_array_elements(bl.value) b where jsonb_typeof(b) <> 'string' or trim(b #>> '{}') = '' or length(b #>> '{}') > 40) then
      perform st_err('ST400', 'Request buttons are up to 40 characters');
    end if;
  end loop;
  f := jsonb_build_object('sides', p_floor->'sides', 'sections', p_floor->'sections',
    'supplies', coalesce(p_floor->'supplies', '[]'), 'timezone', tz, 'night_rollover_hour', nr,
    'hour_blocks', coalesce(p_floor->'hour_blocks', '[]'));
  f := f || jsonb_strip_nulls(jsonb_build_object(
    'host_buttons', coalesce(p_floor->'host_buttons', (select floor->'host_buttons' from st_restaurants where id = p_rid)),
    'runner_buttons', coalesce(p_floor->'runner_buttons', (select floor->'runner_buttons' from st_restaurants where id = p_rid))));
  update st_restaurants set floor = f where id = p_rid;
exception when invalid_text_representation then
  perform st_err('ST400', 'The night start must be a number');
end $$;
create or replace function st_floor_save(p_token text, p_floor jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token, array['manager']);
  if a.demo then perform st_err('ST403', 'The demo account can’t change the floor'); end if;
  perform st_floor_save_core(a.rid, p_floor);
  return st_floor_core(a.rid);
end $$;

-- Before login: the restaurant's name and bar sides for a device linking to it (nothing private).
create or replace function st_restaurant_public(p_code text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select case when active then jsonb_build_object('code', code, 'name', name, 'sides', floor->'sides')
                   else jsonb_build_object('error', 'ST403', 'message', 'ServTek is turned off for this restaurant') end
                   from st_restaurants where code = lower(trim(coalesce(p_code, ''))) or lower(trim(coalesce(p_code, ''))) = any (old_codes)
                   order by (code = lower(trim(coalesce(p_code, '')))) desc limit 1),
                  jsonb_build_object('error', 'ST404', 'message', 'Unknown restaurant code'));
$$;

-- ---------- owner account (admin.html): every restaurant, no dashboards ----------
drop function if exists st_owner_create_restaurant(text,text,text,text,text,text);
drop function if exists st_owner_restaurants(text);
-- Owner password rules: 12+ characters, with letters and numbers, and not the owner's name.
create or replace function st_owner_password_rules(p_password text, p_name text) returns void
language plpgsql immutable as $$
declare pw text := coalesce(p_password, ''); nm text;
begin
  if length(pw) < 12 or pw !~ '[A-Za-z]' or pw !~ '[0-9]' then
    perform st_err('ST400', 'The password needs at least 12 characters, with letters and numbers');
  end if;
  nm := lower(regexp_replace(coalesce(p_name, ''), '\s', '', 'g'));
  if length(nm) >= 3 and length(replace(lower(pw), nm, '')) < 8 then
    perform st_err('ST400', 'The password can’t be mostly your name');
  end if;
end $$;


-- Create the owner, or reset an owner's password (also logs out their devices). SQL editor only:
--   select st_owner_setup('Your Name', 'a long password, 12+ characters');
create or replace function st_owner_setup(p_name text, p_password text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare nm text := left(trim(coalesce(p_name, '')), 40); oid bigint;
begin
  if nm = '' then perform st_err('ST400', 'Enter a name'); end if;
  perform st_owner_password_rules(p_password, p_name);
  select id into oid from st_owners where lower(name) = lower(nm);
  if oid is null then
    insert into st_owners (name, pass_hash) values (nm, crypt(p_password, gen_salt('bf', 10)));
    return 'Owner created. Log in on admin.html with this name and password.';
  end if;
  update st_owners set pass_hash = crypt(p_password, gen_salt('bf', 10)), active = true where id = oid;
  update st_owner_sessions set ended_at = now() where owner_id = oid and ended_at is null;
  return 'Password reset. Log in on admin.html with the new password.';
end $$;

-- Returns the owner id of a session, or raises ST401.
create or replace function st_owner_auth(p_token text) returns bigint
language plpgsql security definer set search_path = public as $$
declare oid bigint;
begin
  select o.id into oid from st_owner_sessions os join st_owners o on o.id = os.owner_id
  where os.token = p_token and os.ended_at is null and os.expires_at > now() and o.active;
  if oid is null then perform st_err('ST401', 'Not logged in'); end if;
  update st_owner_sessions set last_seen = now() where token = p_token;
  return oid;
end $$;

-- A restaurant by code (the owner can open any, including turned-off ones), or ST404.
create or replace function st_rid(p_code text) returns bigint
language plpgsql stable security definer set search_path = public as $$
declare rid bigint;
begin
  select id into rid from st_restaurants where code = lower(trim(coalesce(p_code, '')));
  if rid is null then perform st_err('ST404', 'No restaurant with that code'); end if;
  return rid;
end $$;

create or replace function st_owner_note(p_owner bigint, p_rid bigint, p_action text, p_detail jsonb default '{}') returns void
language sql security definer set search_path = public as $$
  insert into st_owner_log (owner_id, restaurant_id, action, detail) values (p_owner, p_rid, p_action, coalesce(p_detail, '{}'));
$$;

-- Name + password. 10 wrong tries in 15 minutes pause owner logins from that network. Sessions last 12 hours.
create or replace function st_owner_login(p_name text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare o st_owners; ck text := 'owner:' || st_client_key(); tok text;
begin
  if (select count(*) from st_login_failures where username = ck and failed_at > now() - interval '15 minutes') >= 10 then
    perform st_err('ST429', 'Too many wrong tries. Wait 15 minutes.');
  end if;
  select * into o from st_owners where lower(name) = lower(trim(coalesce(p_name, ''))) and active;
  if o.id is null or o.pass_hash <> crypt(coalesce(p_password, ''), o.pass_hash) then
    insert into st_login_failures (username) values (ck);
    return jsonb_build_object('error', 'ST401', 'message', 'Wrong name or password');
  end if;
  tok := encode(gen_random_bytes(32), 'hex');
  insert into st_owner_sessions (token, owner_id, expires_at) values (tok, o.id, now() + interval '12 hours');
  perform st_owner_note(o.id, null, 'logged in');
  return jsonb_build_object('token', tok, 'owner', jsonb_build_object('name', o.name));
end $$;

create or replace function st_owner_logout(p_token text) returns void
language sql security definer set search_path = public as $$
  update st_owner_sessions set ended_at = now() where token = p_token and ended_at is null;
$$;

create or replace function st_owner_me(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token);
begin
  return (select jsonb_build_object('name', name) from st_owners where id = oid);
end $$;

create or replace function st_owner_change_password(p_token text, p_old text, p_new text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare oid bigint := st_owner_auth(p_token); h text;
begin
  select pass_hash into h from st_owners where id = oid;
  if h <> crypt(coalesce(p_old, ''), h) then return jsonb_build_object('error', 'ST401', 'message', 'Current password is wrong'); end if;
  perform st_owner_password_rules(p_new, (select name from st_owners where id = oid));
  update st_owners set pass_hash = crypt(p_new, gen_salt('bf', 10)) where id = oid;
  update st_owner_sessions set ended_at = now() where owner_id = oid and ended_at is null and token <> p_token;
  perform st_owner_note(oid, null, 'changed password');
  return jsonb_build_object('ok', true);
end $$;

-- Every restaurant at a glance.
create or replace function st_owner_restaurants(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token);
begin
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'code', r.code, 'name', r.name, 'demo', r.is_demo, 'active', r.active, 'created_at', r.created_at,
      'demo_rooms', case when r.code = 'demo' then (select count(*) from st_restaurants x where x.demo_expires > now() and x.demo_expires <> 'infinity') end,
      'my_demo_room', case when r.code = 'demo' then (select substr(x.code, 6) from st_restaurants x where x.demo_expires = 'infinity' order by x.id limit 1) end,
      'timezone', r.floor->>'timezone', 'setup_code', r.setup_code, 'address', r.address, 'zip', r.zip,
      'invite_name', r.invite_name, 'invite_email', r.invite_email, 'invited_at', r.invited_at,
      'staff', (select count(*) from st_staff s where s.restaurant_id = r.id and s.active and not s.is_demo),
      'managers', (select coalesce(jsonb_agg(s.display_name order by s.display_name), '[]') from st_staff s
                   where s.restaurant_id = r.id and s.active and not s.is_demo and 'manager' = any (s.dashboards)),
      'requests_7d', (select count(*) from st_requests q where q.restaurant_id = r.id and q.created_at > now() - interval '7 days'
                      and q.status <> 'cancelled'),
      'avg_done_sec_7d', (select round(avg(extract(epoch from q.completed_at - q.created_at))) from st_requests q
                          where q.restaurant_id = r.id and q.created_at > now() - interval '7 days' and q.completed_at is not null),
      'late_7d', (select count(*) from st_requests q where q.restaurant_id = r.id and q.created_at > now() - interval '7 days'
                  and q.escalated_at is not null),
      'last_request_at', (select max(q.created_at) from st_requests q where q.restaurant_id = r.id),
      'on_now', (select count(distinct ss.staff_id) from st_sessions ss join st_staff s on s.id = ss.staff_id
                 where s.restaurant_id = r.id and ss.ended_at is null and ss.expires_at > now() and ss.last_seen > now() - interval '2 minutes'))
    order by r.is_demo, r.active desc, r.id), '[]') from st_restaurants r where r.demo_expires is null);
end $$;

-- Add a restaurant (new code) or change one: rename, turn off / on. A new restaurant starts with the default floor.
drop function if exists st_owner_restaurant_save(text,text,text,text,boolean);
drop function if exists st_owner_restaurant_save(text,text,text,text,boolean,text);
create or replace function st_owner_restaurant_save(p_token text, p_code text, p_name text, p_timezone text, p_active boolean,
  p_address text default null, p_zip text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token); code_ text := lower(trim(coalesce(p_code, ''))); nm text := left(trim(coalesce(p_name, '')), 60);
  addr text := nullif(left(regexp_replace(trim(coalesce(p_address, '')), '\s+', ' ', 'g'), 160), '');
  tz text := nullif(trim(coalesce(p_timezone, '')), ''); r st_restaurants; zp text := nullif(trim(coalesce(p_zip, '')), '');
begin
  if tz is not null and not exists (select 1 from pg_timezone_names where name = tz) then perform st_err('ST400', 'Unknown time zone'); end if;
  if zp is not null and zp !~ '^[0-9]{5}$' then perform st_err('ST400', 'Enter a 5-digit zip code'); end if;
  if code_ = '' then
    -- a new restaurant gets a code like st-4821-11216 (number, then its zip)
    if nm = '' then perform st_err('ST400', 'Enter the restaurant’s name'); end if;
    zp := st_zip_of(zp, addr);
    code_ := st_new_restaurant_code(zp);
  end if;
  select * into r from st_restaurants where code = code_;
  if r.id is null then
    if code_ !~ '^[a-z0-9-]{2,30}$' then perform st_err('ST400', 'The code is 2–30 lowercase letters, numbers or dashes, e.g. rays'); end if;
    if not st_code_free(code_) then perform st_err('ST409', 'That code is taken (or was used before). Pick another.'); end if;
    if nm = '' then perform st_err('ST400', 'Enter the restaurant’s name'); end if;
    insert into st_restaurants (code, name, floor, active, setup_code, address, zip)
      values (code_, nm, st_default_floor() || jsonb_build_object('timezone', coalesce(tz, 'America/New_York')), coalesce(p_active, true),
              st_new_setup_code(), addr, zp)
      returning * into r;
    perform st_owner_note(oid, r.id, 'added restaurant', jsonb_build_object('name', nm));
  else
    if p_address is not null and coalesce(addr, '') is distinct from coalesce(r.address, '') then
      perform st_owner_note(oid, r.id, 'changed address', jsonb_build_object('from', r.address, 'to', addr));
    end if;
    update st_restaurants set name = coalesce(nullif(nm, ''), name), active = coalesce(p_active, active),
      address = case when p_address is null then address else addr end, zip = coalesce(zp, zip),
      floor = case when tz is null then floor else floor || jsonb_build_object('timezone', tz) end
    where id = r.id;
    if r.active and not coalesce(p_active, true) then
      update st_sessions set ended_at = now() where ended_at is null and staff_id in (select id from st_staff where restaurant_id = r.id);
      perform st_owner_note(oid, r.id, 'turned off restaurant');
    elsif not r.active and coalesce(p_active, true) then
      perform st_owner_note(oid, r.id, 'turned on restaurant');
    end if;
    if nm <> '' and nm <> r.name then perform st_owner_note(oid, r.id, 'renamed restaurant', jsonb_build_object('from', r.name, 'to', nm)); end if;
  end if;
  return st_owner_restaurants(p_token);
end $$;

create or replace function st_owner_staff_list(p_token text, p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token);
begin
  return st_staff_list_core(st_rid(p_code));
end $$;

create or replace function st_owner_staff_save(p_token text, p_code text, p_id bigint, p_display_name text,
  p_dashboards text[], p_pin text, p_active boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token); rid bigint := st_rid(p_code);
begin
  perform st_staff_save_core(rid, null, p_id, p_display_name, p_dashboards, p_pin, p_active);
  perform st_owner_note(oid, rid, case when p_id is null then 'added person' else 'changed person' end,
    jsonb_build_object('name', left(trim(coalesce(p_display_name, '')), 40), 'dashboards', to_jsonb(p_dashboards),
      'active', coalesce(p_active, true), 'pin_changed', nullif(trim(coalesce(p_pin, '')), '') is not null));
  return st_staff_list_core(rid);
end $$;

create or replace function st_owner_floor(p_token text, p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token);
begin
  return st_floor_core(st_rid(p_code));
end $$;

create or replace function st_owner_floor_save(p_token text, p_code text, p_floor jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token); rid bigint := st_rid(p_code);
begin
  perform st_floor_save_core(rid, p_floor);
  perform st_owner_note(oid, rid, 'changed floor');
  return st_floor_core(rid);
end $$;

create or replace function st_owner_wifi(p_token text, p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token);
begin
  return (select wifi from st_restaurants where id = st_rid(p_code));
end $$;

create or replace function st_owner_wifi_save(p_token text, p_code text, p_ssid text, p_password text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token); rid bigint := st_rid(p_code); w jsonb;
begin
  w := st_wifi_save_core(rid, p_ssid, p_password, 'WPA');
  perform st_owner_note(oid, rid, 'changed wi-fi', jsonb_build_object('ssid', w->>'ssid'));
  return w;
end $$;

-- One restaurant's requests for a night report (same rows a manager's report uses).
create or replace function st_owner_requests_between(p_token text, p_code text, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token);
begin
  return st_requests_core(st_rid(p_code), p_from, p_to);
end $$;

-- How each restaurant is doing over time: one row per week (p_unit 'week', last p_count weeks) or per night
-- ('night', last p_count nights). Nights use each restaurant's own time zone and night end. Undone requests left out.
create or replace function st_owner_trends(p_token text, p_unit text, p_count int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token); n int := least(greatest(coalesce(p_count, 12), 1), 104);
  unit text := case when p_unit = 'night' then 'night' else 'week' end;
begin
  return (
    with req as (
      select r.id as rid, q.*, extract(epoch from q.completed_at - q.created_at) as done_sec,
        case when q.target_role = 'host' then extract(epoch from q.dispatched_at - q.created_at) end as host_sec,
        ((q.created_at at time zone coalesce(r.floor->>'timezone', 'America/New_York'))
          - make_interval(hours => coalesce((r.floor->>'night_rollover_hour')::int, 5)))::date as night
      from st_restaurants r join st_requests q on q.restaurant_id = r.id
      where not r.is_demo and q.status <> 'cancelled'
        and q.created_at > now() - case when unit = 'week' then make_interval(days => n * 7 + 7) else make_interval(days => n + 2) end
    ), b as (
      select case when unit = 'week' then date_trunc('week', night)::date else night end as bucket, req.*
      from req
    ), agg as (
      select rid, bucket, count(*) as requests, count(completed_at) as done, count(escalated_at) as late,
        round(avg(done_sec)) as avg_done_sec,
        round(percentile_disc(0.9) within group (order by done_sec)) as p90_done_sec,
        round(avg(host_sec)) as avg_host_dispatch_sec,
        (select jsonb_object_agg(f.target_role, jsonb_build_object('n', f.n, 'avg_done_sec', f.a)) from (
           select b2.target_role, count(*) as n, round(avg(b2.done_sec)) as a from b b2
           where b2.rid = b.rid and b2.bucket = b.bucket group by b2.target_role) f) as flows
      from b group by rid, bucket
    ), cut as (
      select * from agg a where a.bucket > (select max(bucket) from agg a2 where a2.rid = a.rid)
        - case when unit = 'week' then n * 7 else n end
    )
    select jsonb_build_object('unit', unit, 'restaurants', coalesce(jsonb_agg(jsonb_build_object(
        'code', r.code, 'name', r.name, 'active', r.active,
        'buckets', coalesce((select jsonb_agg(jsonb_build_object('start', c.bucket, 'requests', c.requests, 'done', c.done,
            'late', c.late, 'avg_done_sec', c.avg_done_sec, 'p90_done_sec', c.p90_done_sec,
            'avg_host_dispatch_sec', c.avg_host_dispatch_sec, 'flows', coalesce(c.flows, '{}'),
            -- the week / night still in progress (its numbers are partial)
            'current', c.bucket = (select case when unit = 'week' then date_trunc('week', x.d)::date else x.d end
              from (select ((now() at time zone coalesce(r.floor->>'timezone', 'America/New_York'))
                      - make_interval(hours => coalesce((r.floor->>'night_rollover_hour')::int, 5)))::date as d) x)) order by c.bucket)
          from cut c where c.rid = r.id), '[]'))
      order by r.id), '[]'))
    from st_restaurants r where not r.is_demo);
end $$;

create or replace function st_owner_log_list(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token);
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('at', l.at, 'owner', o.name, 'restaurant', r.name, 'action', l.action, 'detail', l.detail)
            order by l.at desc), '[]')
          from (select * from st_owner_log order by at desc limit 200) l
          join st_owners o on o.id = l.owner_id left join st_restaurants r on r.id = l.restaurant_id);
end $$;

-- Owner screen → demo sign-ups: who started a demo room, newest first (kept after the rooms delete themselves).
create or replace function st_owner_demo_leads(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token);
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('at', d.created_at, 'restaurant', d.restaurant_name, 'manager', d.manager_name,
            'zip', d.zip, 'phone', d.phone, 'email', d.email, 'room', d.room) order by d.created_at desc), '[]')
          from (select * from st_demo_leads order by created_at desc limit 1000) d);
end $$;

-- ---------- demo account ----------
-- PIN "demo". Opens every dashboard, but only sees requests sent from the demo account, no real staff, no real reports.
-- It lives in the demo restaurant (code demo), so it can never see a real restaurant.
insert into st_staff (display_name, role, dashboards, pin_hash, pin_key, is_demo, restaurant_id)
  select 'Demo', 'manager', array['manager'], extensions.crypt('demo', extensions.gen_salt('bf')), st_pin_key('demo'), true,
         (select id from st_restaurants where code = 'demo')
  where not exists (select 1 from st_staff where is_demo);

-- ---------- private demo rooms ----------
-- "try the demo" starts a private room: a copy of the demo restaurant with its own demo login, shown as a 4-digit room
-- number. Other devices join with that number, so a group testing ServTek only sees its own requests. Rooms delete
-- themselves (with their requests) a day after they start.
create or replace function st_demo_purge() returns void
language plpgsql security definer set search_path = public as $$
declare ids bigint[];
begin
  select coalesce(array_agg(id), '{}') into ids from st_restaurants where demo_expires < now();
  if cardinality(ids) = 0 then return; end if;
  delete from st_visit_checks where request_id in (select id from st_requests where restaurant_id = any (ids));
  delete from st_requests where restaurant_id = any (ids);
  delete from st_sessions where staff_id in (select id from st_staff where restaurant_id = any (ids));
  delete from st_staff where restaurant_id = any (ids);
  delete from st_restaurants where id = any (ids);
end $$;

-- a session for a room's demo login (several dashboards: the device picks one)
create or replace function st_demo_session(p_rid bigint) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare sid bigint; tok text := encode(gen_random_bytes(32), 'hex');
begin
  select id into sid from st_staff where restaurant_id = p_rid and is_demo order by id limit 1;
  insert into st_sessions (token, staff_id, role, side, expires_at) values (tok, sid, null, null, now() + interval '12 hours');
  return jsonb_build_object('room', substr((select code from st_restaurants where id = p_rid), 6), 'token', tok,
    'user', st_user_json(sid, null, null));
end $$;

-- Who tried the demo: asked before a room opens and kept after the room deletes itself (no link to the room's data).
create table if not exists st_demo_leads (
  id              bigserial primary key,
  room            text,
  restaurant_name text not null,
  manager_name    text not null,
  zip             text not null,
  phone           text,
  email           text,
  created_at      timestamptz not null default now(),
  check (phone is not null or email is not null)
);
create index if not exists st_demo_leads_created on st_demo_leads (created_at desc);
alter table st_demo_leads enable row level security;

drop function if exists st_demo_start();
create or replace function st_demo_start(p_restaurant text, p_manager text, p_zip text, p_phone text default null, p_email text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare ck text := st_client_key(); room text; rid bigint; tries int := 0;
  rn text := left(trim(coalesce(p_restaurant, '')), 80); mn text := left(trim(coalesce(p_manager, '')), 60);
  zp text := trim(coalesce(p_zip, '')); ph text := nullif(trim(coalesce(p_phone, '')), ''); em text := nullif(lower(trim(coalesce(p_email, ''))), '');
begin
  if rn = '' then perform st_err('ST400', 'Enter the restaurant name'); end if;
  if mn = '' then perform st_err('ST400', 'Enter the manager''s name'); end if;
  if zp !~ '^[0-9]{5}(-[0-9]{4})?$' then perform st_err('ST400', 'Enter a 5-digit zip code'); end if;
  if ph is null and em is null then perform st_err('ST400', 'Enter a phone number or an email (or both)'); end if;
  if ph is not null and (length(ph) > 30 or ph !~ '^[0-9+() .-]{7,30}$') then perform st_err('ST400', 'Enter a phone number (digits, spaces, + - ( ) only)'); end if;
  if em is not null and (length(em) > 120 or em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then perform st_err('ST400', 'Enter an email like name@example.com'); end if;
  perform st_demo_purge();
  if (select count(*) from st_login_failures where username = 'demo:' || ck and failed_at > now() - interval '1 hour') >= 10 then
    perform st_err('ST429', 'Too many demo rooms from this device. Join one you already started, or try again in an hour.');
  end if;
  if (select count(*) from st_restaurants where demo_expires > now()) >= 500 then
    perform st_err('ST429', 'The demo is busy right now. Try again later.');
  end if;
  loop
    room := lpad((1000 + floor(random() * 9000))::int::text, 4, '0');
    exit when not exists (select 1 from st_restaurants where code = 'demo-' || room);
    tries := tries + 1;
    if tries > 50 then perform st_err('ST429', 'The demo is busy right now. Try again later.'); end if;
  end loop;
  insert into st_restaurants (code, name, floor, wifi, is_demo, demo_expires)
    select 'demo-' || room, rn, floor, wifi, true, now() + interval '1 day' from st_restaurants where code = 'demo'
    returning id into rid;
  insert into st_staff (display_name, role, dashboards, pin_hash, is_demo, restaurant_id)
    values ('Demo', 'manager', array['manager'], crypt(encode(gen_random_bytes(16), 'hex'), gen_salt('bf')), true, rid);
  insert into st_demo_leads (room, restaurant_name, manager_name, zip, phone, email) values (room, rn, mn, zp, ph, em);
  insert into st_login_failures (username) values ('demo:' || ck);
  return st_demo_session(rid);
end $$;

create or replace function st_demo_join(p_room text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare ck text := st_client_key(); rid bigint; room text := regexp_replace(coalesce(p_room, ''), '\D', '', 'g');
begin
  if (select count(*) from st_login_failures where username = ck and failed_at > now() - interval '5 minutes') >= 20 then
    perform st_err('ST429', 'Too many wrong room numbers. Wait 5 minutes.');
  end if;
  select id into rid from st_restaurants where code = 'demo-' || room and demo_expires > now();
  if rid is null then
    insert into st_login_failures (username) values (ck);
    return jsonb_build_object('error', 'ST404', 'message', 'No demo room with that number. Check it on the first device.');
  end if;
  return st_demo_session(rid);
end $$;

-- ---------- getting a new restaurant on ServTek ----------
-- Two ways in, both on the owner screen → requests:
--  1. A one-time sign-up link the owner makes and sends. Whoever opens it fills in the restaurant and themselves; the
--     restaurant is made right away (code st-<number>-<zip>) and they go straight on to the setup steps. It works once.
--  2. "Get ServTek for your restaurant" inside a demo room. It waits for the owner to approve or deny, and stays after the
--     demo room deletes itself (it keeps no link to the room's data).
create table if not exists st_join_links (
  token         text primary key,
  label         text,
  created_by    bigint references st_owners(id) on delete set null,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '30 days',
  used_at       timestamptz,
  restaurant_id bigint references st_restaurants(id) on delete set null
);
alter table st_join_links enable row level security;

create table if not exists st_restaurant_requests (
  id              bigserial primary key,
  source          text not null default 'demo',
  demo_room       text,
  restaurant_name text not null,
  address         text,
  zip             text not null,
  manager_name    text not null,
  phone           text,
  email           text,
  tables_note     text,
  status          text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  decided_at      timestamptz,
  decided_by      bigint references st_owners(id) on delete set null,
  restaurant_id   bigint references st_restaurants(id) on delete set null,
  check (phone is not null or email is not null)
);
create index if not exists st_restaurant_requests_status on st_restaurant_requests (status, created_at desc);
alter table st_restaurant_requests enable row level security;

-- the same checks for every "tell us about your restaurant" form; returns the cleaned-up fields
create or replace function st_clean_restaurant_form(p_restaurant text, p_address text, p_zip text, p_manager text, p_phone text, p_email text)
returns jsonb language plpgsql as $$
declare rn text := left(trim(coalesce(p_restaurant, '')), 60); mn text := left(trim(coalesce(p_manager, '')), 40);
  addr text := nullif(left(regexp_replace(trim(coalesce(p_address, '')), '\s+', ' ', 'g'), 160), '');
  zp text := trim(coalesce(p_zip, '')); ph text := nullif(trim(coalesce(p_phone, '')), ''); em text := nullif(lower(trim(coalesce(p_email, ''))), '');
begin
  if rn = '' then perform st_err('ST400', 'Enter the restaurant name'); end if;
  if zp !~ '^[0-9]{5}$' then perform st_err('ST400', 'Enter a 5-digit zip code'); end if;
  if mn = '' then perform st_err('ST400', 'Enter the manager''s name'); end if;
  if ph is null and em is null then perform st_err('ST400', 'Enter a phone number or an email (or both)'); end if;
  if ph is not null and (length(ph) > 30 or ph !~ '^[0-9+() .-]{7,30}$') then perform st_err('ST400', 'Enter a phone number (digits, spaces, + - ( ) only)'); end if;
  if em is not null and (length(em) > 120 or em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then perform st_err('ST400', 'Enter an email like name@example.com'); end if;
  return jsonb_build_object('restaurant', rn, 'address', addr, 'zip', zp, 'manager', mn, 'phone', ph, 'email', em);
end $$;

-- makes the restaurant (code st-<number>-<zip>, a setup code, the manager as the invitee) and returns it
create or replace function st_make_restaurant(p_owner bigint, f jsonb, p_how text) returns st_restaurants
language plpgsql security definer set search_path = public as $$
declare r st_restaurants;
begin
  insert into st_restaurants (code, name, floor, active, setup_code, address, zip, invite_name, invite_email, invited_at)
    values (st_new_restaurant_code(f->>'zip'), f->>'restaurant', st_default_floor() || jsonb_build_object('timezone', 'America/New_York'), true,
            st_new_setup_code(), f->>'address', f->>'zip', f->>'manager', f->>'email', now())
    returning * into r;
  if p_owner is not null then
    perform st_owner_note(p_owner, r.id, 'added restaurant', jsonb_build_object('name', r.name, 'how', p_how));
  end if;
  return r;
end $$;

-- owner: make a one-time sign-up link (the label is only for the owner, e.g. who it's for)
create or replace function st_owner_join_link(p_token text, p_label text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare oid bigint := st_owner_auth(p_token); tok text := encode(gen_random_bytes(18), 'hex');
begin
  insert into st_join_links (token, label, created_by) values (tok, nullif(left(trim(coalesce(p_label, '')), 60), ''), oid);
  return jsonb_build_object('token', tok);
end $$;

-- owner: requests waiting (and decided), and the sign-up links made in the last 60 days
create or replace function st_owner_requests(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token);
begin
  return jsonb_build_object(
    'requests', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'source', q.source, 'room', q.demo_room, 'restaurant', q.restaurant_name,
        'address', q.address, 'zip', q.zip, 'manager', q.manager_name, 'phone', q.phone, 'email', q.email, 'tables_note', q.tables_note,
        'status', q.status, 'at', q.created_at, 'decided_at', q.decided_at, 'code', r.code, 'setup_code', r.setup_code)
        order by (q.status = 'pending') desc, q.created_at desc), '[]')
      from (select * from st_restaurant_requests order by created_at desc limit 300) q left join st_restaurants r on r.id = q.restaurant_id),
    'links', (select coalesce(jsonb_agg(jsonb_build_object('token', l.token, 'label', l.label, 'at', l.created_at, 'expires_at', l.expires_at,
        'used_at', l.used_at, 'restaurant', r.name, 'code', r.code) order by l.created_at desc), '[]')
      from st_join_links l left join st_restaurants r on r.id = l.restaurant_id where l.created_at > now() - interval '60 days'));
end $$;

-- owner: approve (makes the restaurant; then send the manager their setup link) or deny a request
create or replace function st_owner_request_decide(p_token text, p_id bigint, p_approve boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare oid bigint := st_owner_auth(p_token); q st_restaurant_requests; r st_restaurants;
begin
  select * into q from st_restaurant_requests where id = p_id for update;
  if q.id is null then perform st_err('ST404', 'Request not found'); end if;
  if q.status <> 'pending' then perform st_err('ST409', 'This request was already ' || q.status || '.'); end if;
  if p_approve then
    r := st_make_restaurant(oid, jsonb_build_object('restaurant', q.restaurant_name, 'address', q.address, 'zip', q.zip,
      'manager', q.manager_name, 'email', q.email), 'approved demo request');
    update st_restaurant_requests set status = 'approved', decided_at = now(), decided_by = oid, restaurant_id = r.id where id = q.id;
  else
    update st_restaurant_requests set status = 'denied', decided_at = now(), decided_by = oid where id = q.id;
    perform st_owner_note(oid, null, 'denied request', jsonb_build_object('name', q.restaurant_name));
  end if;
  return st_owner_requests(p_token);
end $$;

-- the one-time link page: is the link still good?
create or replace function st_join_check(p_link text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ck text := st_client_key(); l st_join_links;
begin
  if (select count(*) from st_login_failures where username = ck and failed_at > now() - interval '5 minutes') >= 20 then
    perform st_err('ST429', 'Too many tries. Wait 5 minutes.');
  end if;
  select * into l from st_join_links where token = coalesce(p_link, '');
  if l.token is null then
    insert into st_login_failures (username) values (ck);
    return jsonb_build_object('error', 'ST404', 'message', 'This sign-up link isn’t right. Ask whoever sent it for a new one.');
  end if;
  if l.used_at is not null then return jsonb_build_object('error', 'ST409', 'message', 'This sign-up link was already used. If that was you, finish setting up with your setup code.'); end if;
  if l.expires_at < now() then return jsonb_build_object('error', 'ST410', 'message', 'This sign-up link has expired. Ask whoever sent it for a new one.'); end if;
  return jsonb_build_object('ok', true);
end $$;

-- the one-time link page: makes the restaurant right away and returns its setup code for the setup steps
create or replace function st_join_submit(p_link text, p_restaurant text, p_address text, p_zip text, p_manager text,
  p_phone text default null, p_email text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare chk jsonb := st_join_check(p_link); f jsonb; l st_join_links; r st_restaurants;
begin
  if chk ? 'error' then return chk; end if;
  f := st_clean_restaurant_form(p_restaurant, p_address, p_zip, p_manager, p_phone, p_email);
  select * into l from st_join_links where token = p_link for update;
  if l.used_at is not null then return jsonb_build_object('error', 'ST409', 'message', 'This sign-up link was already used.'); end if;
  r := st_make_restaurant(l.created_by, f, 'one-time sign-up link');
  update st_join_links set used_at = now(), restaurant_id = r.id where token = l.token;
  insert into st_restaurant_requests (source, restaurant_name, address, zip, manager_name, phone, email, status, decided_at, restaurant_id)
    values ('link', f->>'restaurant', f->>'address', f->>'zip', f->>'manager', f->>'phone', f->>'email', 'approved', now(), r.id);
  return jsonb_build_object('setup_code', r.setup_code, 'code', r.code, 'name', r.name);
end $$;

-- in a demo: this room's request so far (or the details given to open the room, to start from)
create or replace function st_demo_request_get(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; rm text; q st_restaurant_requests; d st_demo_leads;
begin
  select * into a from st_auth(p_token);
  if not a.demo then perform st_err('ST403', 'Only from the demo'); end if;
  rm := substring((select code from st_restaurants where id = a.rid) from '^demo-([0-9]{4})$');
  if rm is not null then
    select * into q from st_restaurant_requests where demo_room = rm and source = 'demo' and created_at > now() - interval '2 days' order by id desc limit 1;
    if q.id is not null then
      return jsonb_build_object('status', q.status, 'restaurant', q.restaurant_name, 'address', q.address, 'zip', q.zip, 'manager', q.manager_name,
        'phone', q.phone, 'email', q.email, 'tables_note', q.tables_note);
    end if;
    select * into d from st_demo_leads d0 where d0.room = rm and d0.created_at > now() - interval '2 days' order by d0.id desc limit 1;
    if d.id is not null then
      return jsonb_build_object('status', null, 'restaurant', d.restaurant_name, 'zip', d.zip, 'manager', d.manager_name, 'phone', d.phone, 'email', d.email);
    end if;
  end if;
  return jsonb_build_object('status', null);
end $$;

-- in a demo: send (or update, while it's still waiting) the request for the owner to approve
create or replace function st_demo_request(p_token text, p_restaurant text, p_address text, p_zip text, p_manager text,
  p_phone text default null, p_email text default null, p_tables_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record; room text; f jsonb; q st_restaurant_requests; ck text := st_client_key();
  tn text := nullif(left(trim(coalesce(p_tables_note, '')), 300), '');
begin
  select * into a from st_auth(p_token);
  if not a.demo then perform st_err('ST403', 'Only from the demo'); end if;
  f := st_clean_restaurant_form(p_restaurant, p_address, p_zip, p_manager, p_phone, p_email);
  room := substring((select code from st_restaurants where id = a.rid) from '^demo-([0-9]{4})$');
  if room is not null then
    select * into q from st_restaurant_requests where demo_room = room and source = 'demo' and created_at > now() - interval '2 days' order by id desc limit 1;
  end if;
  if q.id is not null and q.status <> 'pending' then perform st_err('ST409', 'Your request was already ' || q.status || '.'); end if;
  if q.id is not null then
    update st_restaurant_requests set restaurant_name = f->>'restaurant', address = f->>'address', zip = f->>'zip', manager_name = f->>'manager',
      phone = f->>'phone', email = f->>'email', tables_note = tn, updated_at = now() where id = q.id;
  else
    if (select count(*) from st_login_failures where username = 'req:' || ck and failed_at > now() - interval '1 day') >= 5 then
      perform st_err('ST429', 'Too many requests from this device today.');
    end if;
    insert into st_restaurant_requests (source, demo_room, restaurant_name, address, zip, manager_name, phone, email, tables_note)
      values ('demo', room, f->>'restaurant', f->>'address', f->>'zip', f->>'manager', f->>'phone', f->>'email', tn);
    insert into st_login_failures (username) values ('req:' || ck);
  end if;
  return st_demo_request_get(p_token);
end $$;

-- ---------- the owner's own demo room ----------
-- A demo room that never expires, for showing ServTek to people: join it from "try the demo" → join, with its room number
-- (no sign-up form, so it doesn't count as a demo sign-up). The owner can pick its number, or clear it out after a showing.
create or replace function st_owner_demo_room(p_token text, p_room text default null, p_clear boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare oid bigint := st_owner_auth(p_token); rid bigint; cur text; nr text := regexp_replace(coalesce(p_room, ''), '\D', '', 'g'); tries int := 0;
begin
  select id, substr(code, 6) into rid, cur from st_restaurants where demo_expires = 'infinity' order by id limit 1;
  if p_clear then
    if rid is null then perform st_err('ST404', 'You don’t have a demo room yet'); end if;
    delete from st_visit_checks where request_id in (select id from st_requests where restaurant_id = rid);
    delete from st_requests where restaurant_id = rid;
    perform st_owner_note(oid, null, 'cleared demo room', jsonb_build_object('room', cur));
    return jsonb_build_object('room', cur);
  end if;
  if nr <> '' and nr !~ '^[0-9]{4}$' then perform st_err('ST400', 'The room number is 4 digits'); end if;
  if nr = '' then
    if rid is not null and p_room is null then return jsonb_build_object('room', cur); end if;   -- already have one
    loop
      nr := lpad((1000 + floor(random() * 9000))::int::text, 4, '0');
      exit when not exists (select 1 from st_restaurants where code = 'demo-' || nr);
      tries := tries + 1; if tries > 50 then perform st_err('ST429', 'Try again'); end if;
    end loop;
  elsif nr = cur then return jsonb_build_object('room', cur);
  elsif exists (select 1 from st_restaurants where code = 'demo-' || nr) then
    perform st_err('ST409', 'Someone is using that room number right now. Pick another.');
  end if;
  if rid is null then
    insert into st_restaurants (code, name, floor, wifi, is_demo, demo_expires)
      select 'demo-' || nr, name, floor, wifi, true, 'infinity' from st_restaurants where code = 'demo'
      returning id into rid;
    insert into st_staff (display_name, role, dashboards, pin_hash, is_demo, restaurant_id)
      values ('Demo', 'manager', array['manager'], crypt(encode(gen_random_bytes(16), 'hex'), gen_salt('bf')), true, rid);
  else
    update st_restaurants set code = 'demo-' || nr where id = rid;
  end if;
  perform st_owner_note(oid, null, 'set demo room', jsonb_build_object('from', cur, 'to', nr));
  return jsonb_build_object('room', nr);
end $$;

-- ---------- push notifications ----------
-- Phones that turned on alerts get a notification when something needs them, even with ServTek closed or the phone
-- locked: runners (host needs), the host (runner needs a server), the busser (bar needs), whoever a nudge is for, and
-- managers (late requests). Bartenders never get them: the bar iPad stays on screen.
-- How it flows: a request is sent / nudged / goes late → a row in st_push_outbox → pg_net wakes the "push" Edge
-- Function → it sends the notification to every phone logged in on that dashboard at that restaurant.
do $$ begin create extension if not exists pg_net;
exception when others then raise notice 'pg_net is not available here: push notifications need it on Supabase'; end $$;

insert into st_settings (key, value) values ('push_url', '"https://lnokyqzdncnvqpuvotpt.supabase.co/functions/v1/push"')
  on conflict (key) do nothing;

-- One row per phone (its push address), tied to the login on it: logging out or the 12-hour logout stops its alerts.
create table if not exists st_push_subs (
  endpoint      text primary key,
  p256dh        text not null,
  auth          text not null,
  session_token text references st_sessions(token) on delete cascade,
  staff_id      bigint references st_staff(id) on delete cascade,
  restaurant_id bigint references st_restaurants(id) on delete cascade,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists st_push_subs_session on st_push_subs (session_token);
alter table st_push_subs enable row level security;

create table if not exists st_push_outbox (
  id            bigserial primary key,
  restaurant_id bigint not null references st_restaurants(id) on delete cascade,
  target_role   text not null,                 -- the dashboard to notify
  only_staff    bigint,                        -- just this person (a nudge on a runner's own request)
  only_token    text,                          -- just this phone (a test)
  title         text not null,
  body          text not null,
  url           text not null,
  tag           text,
  created_at    timestamptz not null default now(),
  sent_at       timestamptz
);
alter table st_push_outbox add column if not exists grp text;   -- joins the items of one send into one alert
create index if not exists st_push_outbox_open on st_push_outbox (id) where sent_at is null;
alter table st_push_outbox enable row level security;

-- The signing keys (VAPID). Made by the Edge Function the first time it runs; the private key never leaves Supabase.
create table if not exists st_push_keys (
  id          int primary key default 1 check (id = 1),
  public_key  text not null,
  private_jwk jsonb not null,
  created_at  timestamptz not null default now()
);
alter table st_push_keys enable row level security;

-- "2 × Ice", "Large side plates x4, Salt x2", "Check" (as the screens show it)
create or replace function st_push_label(r st_requests) returns text
language sql stable set search_path = public as $$
  select case when r.item_type = 'bus' then '' when coalesce(r.quantity, 1) > 1 or (r.target_role = 'busser' and r.item_text !~ '\d')
              then coalesce(r.quantity, 1) || ' × ' else '' end || r.item_text;
$$;
-- "T7", "outdoor", "window side"
create or replace function st_push_where(r st_requests) returns text
language sql stable security definer set search_path = public as $$
  select nullif(concat_ws(' · ',
    upper(r.seat),
    case when r.seat is null and r.section is not null then
      (select s->>'label' from st_restaurants x, jsonb_array_elements(x.floor->'sections') s where x.id = r.restaurant_id and s->>'id' = r.section limit 1) end,
    case when r.target_role in ('busser', 'bartender') and r.side is not null then
      lower((select x.floor->'sides'->r.side->>'label' from st_restaurants x where x.id = r.restaurant_id)) end), '');
$$;

-- Wake the Edge Function (after this transaction commits). Never blocks or fails a request.
create or replace function st_push_wake() returns void
language plpgsql security definer set search_path = public as $$
declare u text := (select value #>> '{}' from st_settings where key = 'push_url');
begin
  if coalesce(u, '') = '' or not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                          where n.nspname = 'net' and p.proname = 'http_post') then return; end if;
  execute 'select net.http_post(url := $1, body := ''{}''::jsonb, headers := ''{"Content-Type":"application/json"}''::jsonb)' using u;
exception when others then null;
end $$;

-- New requests: runners (host needs), host (runner needs a server), busser (bar needs, one alert per bar side).
create or replace function st_push_on_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare g record; any_ boolean := false;
begin
  -- one alert per send: items added in the same transaction (a bartender's supply list) join the same alert
  for g in
    select n.restaurant_id rid,
           case n.target_role when 'run' then 'runner' else n.target_role end as role_,
           n.target_role || ':' || coalesce(case when n.target_role = 'busser' then max(n.side) end, '') as grp,
           case n.target_role when 'run' then 'Host needs'
                              when 'host' then 'Runner needs a server'
                              when 'busser' then case when max(n.side) is null then 'Table needs bussing' else 'Bar needs' || coalesce(' · ' || lower((select x.floor->'sides'->max(n.side)->>'label' from st_restaurants x where x.id = n.restaurant_id)), '') end end as title,
           string_agg(st_push_label(n) || case when n.target_role = 'host' or n.item_type = 'bus' then coalesce(' · ' || st_push_where(n), '') else '' end, ', ' order by n.id) as body,
           case n.target_role when 'run' then 'runner.html' when 'host' then 'host.html' else 'busser.html' end as url,
           'req-' || min(n.id) as tag
    from new_rows n
    where n.target_role in ('run', 'host', 'busser') and n.status <> 'cancelled'
    group by n.restaurant_id, n.target_role, case when n.target_role = 'busser' then n.side end
  loop
    any_ := true;
    update st_push_outbox set body = left(body || ', ' || g.body, 300)
      where restaurant_id = g.rid and grp = g.grp and created_at = now() and sent_at is null;
    if not found then
      insert into st_push_outbox (restaurant_id, target_role, grp, title, body, url, tag)
        values (g.rid, g.role_, g.grp, g.title, left(g.body, 300), g.url, g.tag);
    end if;
  end loop;
  if any_ then perform st_push_wake(); end if;
  return null;
end $$;
drop trigger if exists st_push_insert on st_requests;
create trigger st_push_insert after insert on st_requests referencing new table as new_rows
  for each statement execute function st_push_on_insert();

-- A nudge: whoever the request waits on (a runner's own logged request: just that runner). Never the bar.
create or replace function st_push_on_nudge() returns trigger
language plpgsql security definer set search_path = public as $$
declare screen text := case new.target_role when 'run' then 'runner' else new.target_role end;
begin
  if new.nudged_at is null or new.nudged_at is not distinct from old.nudged_at or screen = 'bartender' then return null; end if;
  insert into st_push_outbox (restaurant_id, target_role, only_staff, title, body, url, tag)
  values (new.restaurant_id, screen, case when new.target_role = 'runner' then new.created_by end,
          'Nudge from ' || coalesce((select display_name from st_staff where id = new.nudged_by), 'the manager'),
          left(st_push_label(new) || coalesce(' · ' || st_push_where(new), ''), 300), screen || '.html', 'nudge-' || new.id);
  perform st_push_wake();
  return null;
end $$;
drop trigger if exists st_push_nudge on st_requests;
create trigger st_push_nudge after update of nudged_at on st_requests
  for each row execute function st_push_on_nudge();

-- Requests that just went late (3 minutes): the managers.
create or replace function st_push_on_late() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into st_push_outbox (restaurant_id, target_role, title, body, url, tag)
  select n.restaurant_id, 'manager',
         case when count(*) = 1 then 'Late request' else count(*) || ' late requests' end,
         left(string_agg(st_push_label(n) || coalesce(' · ' || st_push_where(n), ''), ', ' order by n.id), 300),
         'manager.html', 'late-' || min(n.id)
  from new_rows n join old_rows o on o.id = n.id
  where o.escalated_at is null and n.escalated_at is not null and n.status <> 'cancelled'
  group by n.restaurant_id;
  if found then perform st_push_wake(); end if;
  return null;
end $$;
drop trigger if exists st_push_late on st_requests;
create trigger st_push_late after update on st_requests referencing old table as old_rows new table as new_rows
  for each statement execute function st_push_on_late();

-- This phone: turn alerts on (or re-tie them to the login now on it).
create or replace function st_push_subscribe(p_token text, p_endpoint text, p_p256dh text, p_auth text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token);
  if p_endpoint is null or length(p_endpoint) > 1000
     or p_endpoint !~ '^https://([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)/' then
    perform st_err('ST400', 'This browser’s push address isn’t supported');
  end if;
  if coalesce(length(p_p256dh), 0) not between 80 and 100 or coalesce(length(p_auth), 0) not between 16 and 32 then
    perform st_err('ST400', 'Bad push keys');
  end if;
  insert into st_push_subs (endpoint, p256dh, auth, session_token, staff_id, restaurant_id)
    values (p_endpoint, p_p256dh, p_auth, p_token, a.staff_id, a.rid)
    on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, session_token = excluded.session_token,
      staff_id = excluded.staff_id, restaurant_id = excluded.restaurant_id, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function st_push_unsubscribe(p_token text, p_endpoint text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token);
  delete from st_push_subs where endpoint = p_endpoint and staff_id = a.staff_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function st_push_public_key() returns text
language sql stable security definer set search_path = public as $$ select public_key from st_push_keys where id = 1; $$;

-- "send a test" to this device (5 per 10 minutes)
create or replace function st_push_test(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from st_auth(p_token);
  if not exists (select 1 from st_push_subs where session_token = p_token) then perform st_err('ST409', 'Turn on alerts on this device first'); end if;
  if (select count(*) from st_push_outbox where only_token = p_token and created_at > now() - interval '10 minutes') >= 5 then
    perform st_err('ST429', 'Too many tests. Try again in a few minutes.');
  end if;
  insert into st_push_outbox (restaurant_id, target_role, only_token, title, body, url, tag)
    values (a.rid, coalesce(a.role, 'none'), p_token, 'ServTek alerts are on',
            'When a teammate needs you, it will show up like this.', coalesce(nullif(a.role, 'bartender'), 'index') || '.html', 'test');
  perform st_push_wake();
  return jsonb_build_object('ok', true);
end $$;

-- ----- for the Edge Function only (service role) -----
-- Take up to p_limit unsent alerts (newer than 10 minutes), each with the phones to send it to.
create or replace function st_push_claim(p_limit int default 50) returns jsonb
language plpgsql security definer set search_path = public as $$
declare out jsonb;
begin
  delete from st_push_outbox where created_at < now() - interval '2 days';
  with c as (
    update st_push_outbox o set sent_at = now()
    where o.id in (select id from st_push_outbox where sent_at is null and created_at > now() - interval '10 minutes'
                   order by id limit greatest(1, least(coalesce(p_limit, 50), 200)) for update skip locked)
    returning o.*)
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id,
      'payload', jsonb_build_object('title', c.title, 'body', c.body, 'url', c.url, 'tag', c.tag),
      'subs', (select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
               from st_push_subs s join st_sessions ss on ss.token = s.session_token
               where ss.ended_at is null and ss.expires_at > now() and s.restaurant_id = c.restaurant_id
                 and case when c.only_token is not null then ss.token = c.only_token
                          else ss.role = c.target_role and ss.role <> 'bartender' and (c.only_staff is null or ss.staff_id = c.only_staff) end))
    order by c.id), '[]'::jsonb) into out
  from c;
  return out;
end $$;

-- Phones the push service says are gone (uninstalled, alerts turned off).
create or replace function st_push_gone(p_endpoints text[]) returns void
language sql security definer set search_path = public as $$ delete from st_push_subs where endpoint = any (p_endpoints); $$;

create or replace function st_push_keys_get() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('public_key', public_key, 'private_jwk', private_jwk) from st_push_keys where id = 1;
$$;
-- First run only: keeps the keys already there if two runs race.
create or replace function st_push_keys_set(p_public text, p_private jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  insert into st_push_keys (id, public_key, private_jwk) values (1, p_public, p_private) on conflict (id) do nothing;
  return st_push_keys_get();
end $$;

-- ---------- permissions ----------
-- Functions are callable by everyone by default in Postgres; lock all down, then open only the API.
revoke all on all functions in schema public from public;
-- Restaurants nobody works at yet (e.g. Ray's) get a setup code for signup.html. Not Milly's: its floor is already set up
-- (its first manager is added with st_bootstrap_manager), and the guide would replace it.
update st_restaurants set setup_code = null where code = 'millys';
update st_restaurants r set setup_code = st_new_setup_code()
  where setup_code is null and not is_demo and code <> 'millys' and not exists (select 1 from st_staff s where s.restaurant_id = r.id and not s.is_demo);

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all functions in schema public from anon, authenticated';
    execute 'grant execute on function st_login(text,text,text), st_switch(text,text,text), st_logout(text), st_me(text), st_queue(text),
      st_create_request(text,text,text,text,text,text,text,int,text,text),
      st_create_supplies(text,jsonb,text,text,text), st_complete(text,bigint), st_dispatch(text,bigint),
      st_cancel(text,bigint), st_edit_request(text,bigint,text,int,text,text), st_update_profile(text,text,text,text), st_team(text), st_suggest_pin(text), st_set_visit_check(text,bigint,text), st_requests_between(text,timestamptz,timestamptz),
      st_staff_list(text),
      st_staff_save(text,bigint,text,text[],text,boolean), st_change_pin(text,text), st_nudge(text,bigint),
      st_wifi(text), st_wifi_save(text,text,text,text), st_floor(text), st_floor_save(text,jsonb), st_restaurant_public(text),
      st_signup_check(text), st_signup(text,text,text,text,text,text[],text[],jsonb,text), st_owner_setup_code(text,text), st_owner_invite(text,text,text,text), st_owner_restaurant_code(text,text,text), st_demo_start(text,text,text,text,text), st_demo_join(text),
      st_push_subscribe(text,text,text,text), st_push_unsubscribe(text,text), st_push_public_key(), st_push_test(text),
      st_owner_login(text,text), st_owner_logout(text), st_owner_me(text), st_owner_change_password(text,text,text),
      st_owner_restaurants(text), st_owner_restaurant_save(text,text,text,text,boolean,text,text),
      st_owner_staff_list(text,text), st_owner_staff_save(text,text,bigint,text,text[],text,boolean),
      st_owner_floor(text,text), st_owner_floor_save(text,text,jsonb), st_owner_wifi(text,text), st_owner_wifi_save(text,text,text,text),
      st_owner_requests_between(text,text,timestamptz,timestamptz), st_owner_trends(text,text,int), st_owner_log_list(text), st_owner_demo_leads(text), st_owner_demo_room(text,text,boolean),
      st_owner_join_link(text,text), st_owner_requests(text), st_owner_request_decide(text,bigint,boolean),
      st_join_check(text), st_join_submit(text,text,text,text,text,text,text),
      st_demo_request_get(text), st_demo_request(text,text,text,text,text,text,text,text)
      to anon, authenticated';
  end if;
end $$;
-- The push Edge Function calls these with the service role (never the app).
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function st_push_claim(int), st_push_gone(text[]), st_push_keys_get(), st_push_keys_set(text,jsonb) to service_role';
  end if;
end $$;
-- st_bootstrap_manager and st_owner_setup stay callable only from the SQL editor (database owner).
