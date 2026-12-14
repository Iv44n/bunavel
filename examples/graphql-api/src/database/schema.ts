/**
 * The tables, created at boot when they don't exist. Kept in a TypeScript string rather than a
 * .sql file so `bunavel build` bundles it. A larger app would run versioned migrations instead.
 */
export const SCHEMA = /* sql */ `
  create table if not exists users (
    id int generated always as identity primary key,
    email text not null unique,
    name text not null,
    password_hash text not null,
    created_at timestamptz not null default now()
  );

  create table if not exists sessions (
    token_hash text primary key,
    user_id int not null references users (id) on delete cascade,
    expires_at timestamptz not null
  );

  create table if not exists posts (
    id int generated always as identity primary key,
    author_id int not null references users (id) on delete cascade,
    title text not null,
    body text not null,
    published_at timestamptz,
    created_at timestamptz not null default now()
  );

  create index if not exists posts_feed on posts (published_at desc, id desc)
    where published_at is not null;

  create table if not exists comments (
    id int generated always as identity primary key,
    post_id int not null references posts (id) on delete cascade,
    author_id int not null references users (id) on delete cascade,
    body text not null,
    created_at timestamptz not null default now()
  );

  create index if not exists comments_by_post on comments (post_id, id);
`;
