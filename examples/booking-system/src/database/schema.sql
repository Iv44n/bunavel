-- Instants are timestamptz (stored as UTC). Opening hours are wall-clock times in the
-- resource's own IANA time zone.

-- For the exclusion constraint below: lets a GiST index compare resource_id with =.
create extension if not exists btree_gist;

create table if not exists users (
  id serial primary key,
  email text not null unique,
  password_hash text not null,
  role text not null default 'customer' check (role in ('customer', 'staff')),
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  token_hash text primary key,
  user_id int not null references users (id) on delete cascade,
  expires_at timestamptz not null
);

create index if not exists sessions_expires_at_idx on sessions (expires_at);

create table if not exists resources (
  id serial primary key,
  name text not null,
  time_zone text not null,
  opens_at time not null,
  closes_at time not null,
  slot_minutes int not null check (slot_minutes between 5 and 480),
  active boolean not null default true,
  check (closes_at > opens_at)
);

create table if not exists bookings (
  id serial primary key,
  resource_id int not null references resources (id),
  user_id int not null references users (id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'confirmed' check (status in ('confirmed', 'cancelled')),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  check (ends_at > starts_at),
  -- The last line of defence: two confirmed bookings of one resource can never overlap.
  constraint bookings_no_overlap exclude using gist (
    resource_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  ) where (status = 'confirmed')
);

create index if not exists bookings_user_id_idx on bookings (user_id);
