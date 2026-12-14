-- The app's tables. Every row a tenant owns carries its org_id.
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  token_hash text primary key,
  user_id uuid not null references users (id) on delete cascade,
  expires_at timestamptz not null
);

create table if not exists organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists memberships (
  org_id uuid not null references organizations (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'member')),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

create table if not exists invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations (id) on delete cascade,
  email text not null,
  role text not null check (role in ('admin', 'member')),
  token_hash text not null,
  invited_by uuid not null references users (id),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

-- One open invitation per email and organization: inviting again replaces its link.
create unique index if not exists invitations_open_idx on invitations (org_id, email)
  where accepted_at is null;

create table if not exists projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations (id) on delete cascade,
  name text not null,
  description text not null default '',
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists projects_org_idx on projects (org_id, created_at);

create table if not exists audit_events (
  id bigint generated always as identity primary key,
  org_id uuid not null references organizations (id) on delete cascade,
  actor_id uuid references users (id) on delete set null,
  action text not null,
  target text not null,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create index if not exists audit_events_org_idx on audit_events (org_id, id desc);
