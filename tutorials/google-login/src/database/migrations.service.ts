import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { getMigrations } from 'better-auth/db/migration';
import { BETTER_AUTH } from '../identity/identity.constants';

/** Creates or updates the schema: Better Auth's tables first, then the app's. Safe to rerun. */
@Injectable()
export class MigrationsService {
  private readonly sql = inject(Sql);
  private readonly auth = inject(BETTER_AUTH);

  async run(): Promise<void> {
    // user, session, account, verification and the jwt plugin's jwks table.
    const { runMigrations } = await getMigrations(this.auth.options);

    await runMigrations();
    await this.sql.begin(async (tx) => {
      // One user per Google account, enforced by the database rather than by a lookup first.
      await tx`
        create unique index if not exists account_provider_account
        on account ("providerId", "accountId")`;
      // One row per sign-in. Deleting it revokes every refresh token it handed out.
      await tx`
        create table if not exists refresh_sessions (
          id uuid primary key default gen_random_uuid(),
          user_id text not null references "user" (id) on delete cascade,
          authenticated_at timestamptz not null default now(),
          expires_at timestamptz not null
        )`;
      await tx`
        create index if not exists refresh_sessions_user on refresh_sessions (user_id)`;
      await tx`
        create table if not exists refresh_tokens (
          token_hash text primary key,
          session_id uuid not null references refresh_sessions (id) on delete cascade,
          expires_at timestamptz not null,
          used_at timestamptz
        )`;
      await tx`
        create index if not exists refresh_tokens_session on refresh_tokens (session_id)`;
      await tx`
        create table if not exists notes (
          id uuid primary key default gen_random_uuid(),
          user_id text not null references "user" (id) on delete cascade,
          title text not null,
          body text not null default '',
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
        )`;
      await tx`
        create index if not exists notes_user_created on notes (user_id, created_at desc)`;
    });
  }
}
