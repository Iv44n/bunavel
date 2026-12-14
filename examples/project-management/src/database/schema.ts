/**
 * The tables, created at boot when they don't exist. Kept in a TypeScript string rather than a
 * .sql file so `bunavel build` bundles it. A larger app would run versioned migrations instead.
 */
export const SCHEMA = /* sql */ `
  create table if not exists users (
    id int generated always as identity primary key,
    email text not null unique,
    name text not null,
    password_hash text not null
  );

  create table if not exists sessions (
    token_hash text primary key,
    user_id int not null references users (id) on delete cascade,
    expires_at timestamptz not null
  );

  create table if not exists projects (
    id int generated always as identity primary key,
    name text not null,
    created_at timestamptz not null default now()
  );

  create table if not exists project_members (
    project_id int not null references projects (id) on delete cascade,
    user_id int not null references users (id) on delete cascade,
    role text not null check (role in ('owner', 'member')),
    primary key (project_id, user_id)
  );

  create table if not exists invitations (
    id int generated always as identity primary key,
    project_id int not null references projects (id) on delete cascade,
    email text not null,
    invited_by int not null references users (id) on delete cascade,
    created_at timestamptz not null default now(),
    unique (project_id, email)
  );

  create index if not exists invitations_by_email on invitations (email);

  create table if not exists tasks (
    id int generated always as identity primary key,
    project_id int not null references projects (id) on delete cascade,
    title text not null,
    description text not null default '',
    status text not null default 'todo' check (status in ('todo', 'doing', 'done')),
    assignee_id int references users (id) on delete set null,
    due_at timestamptz,
    reminded_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  create index if not exists tasks_by_project on tasks (project_id, id);
  create index if not exists tasks_due on tasks (due_at)
    where reminded_at is null and status <> 'done' and assignee_id is not null;

  create table if not exists comments (
    id int generated always as identity primary key,
    task_id int not null references tasks (id) on delete cascade,
    author_id int not null references users (id) on delete cascade,
    body text not null,
    created_at timestamptz not null default now()
  );

  create table if not exists notifications (
    id int generated always as identity primary key,
    user_id int not null references users (id) on delete cascade,
    task_id int not null references tasks (id) on delete cascade,
    message text not null,
    created_at timestamptz not null default now(),
    read_at timestamptz
  );
`;
