import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  inject,
} from 'bunavel';
import { Sql } from 'bunavel/sql';
import { AppConfig } from '../config/app.config';
import type { CurrentUser } from '../identity/dto/tokens.dto';
import { GoogleIdTokenVerifier } from '../identity/google/google-id-token.verifier';
import { RefreshTokensService } from '../identity/refresh-tokens.service';
import type { ConnectedAccount } from './interfaces/connected-account.interface';

interface AccountRow {
  id: string;
  provider: string;
  accountId: string;
  connectedAt: Date;
}

/** Postgres' unique_violation, as Bun's SQL client reports it. */
const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { errno?: unknown }).errno === '23505';

/**
 * The sign-in methods connected to a user: `credential` (email and password) and `google`.
 * They are rows of Better Auth's `account` table, which this service reads and writes with SQL.
 */
@Injectable()
export class AccountsService {
  private readonly sql = inject(Sql);
  private readonly google = inject(GoogleIdTokenVerifier);
  private readonly refreshTokens = inject(RefreshTokensService);
  private readonly config = inject(AppConfig);

  async list(userId: string): Promise<ConnectedAccount[]> {
    const rows = await this.accounts(userId, this.sql);

    return rows.map(({ provider, accountId, connectedAt }) => ({
      provider,
      accountId,
      connectedAt,
    }));
  }

  /** Connects the Google account behind a fresh ID token to the signed-in user. */
  async connectGoogle(user: CurrentUser, idToken: string, nonce?: string) {
    await this.requireRecentSignIn(user);

    const claims = await this.google.verify(idToken, nonce);

    if (!claims) throw new UnauthorizedException('Invalid ID token');

    const alreadyConnected = await this.sql
      .begin(async (tx) => {
        const accounts = await this.lockAccounts(user.id, tx);
        const current = accounts.find((a) => a.provider === 'google');

        if (current?.accountId === claims.sub) return true;

        if (current) throw new ConflictException('Disconnect your Google account first');

        await tx`
          insert into account (id, "accountId", "providerId", "userId", "createdAt", "updatedAt")
          values (${crypto.randomUUID()}, ${claims.sub}, 'google', ${user.id}, now(), now())`;

        return false;
      })
      .catch((error: unknown) => {
        // The unique index on (providerId, accountId): another user has this Google account.
        if (isUniqueViolation(error)) {
          throw new ConflictException('This Google account is connected to another user');
        }

        throw error;
      });

    return alreadyConnected ? this.list(user.id) : this.changed(user);
  }

  /** Disconnects a provider, as long as the user keeps another way to sign in. */
  async disconnect(user: CurrentUser, provider: string): Promise<ConnectedAccount[]> {
    await this.requireRecentSignIn(user);
    await this.sql.begin(async (tx) => {
      const accounts = await this.lockAccounts(user.id, tx);
      const account = accounts.find((a) => a.provider === provider);

      if (!account) throw new NotFoundException(`No ${provider} account is connected`);

      if (accounts.length === 1) throw new ConflictException("Can't disconnect the last account");

      await tx`delete from account where id = ${account.id}`;
    });

    return this.changed(user);
  }

  /**
   * A stolen access token must not be enough to add an attacker's Google account: changes need
   * a sign-in (not a refresh) from the last RECENT_AUTH_MAX_AGE seconds, that is still signed in.
   */
  private async requireRecentSignIn(user: CurrentUser) {
    if (!(await this.refreshTokens.isActive(user.sessionId))) {
      throw new UnauthorizedException('This sign-in has ended');
    }

    if (Date.now() / 1000 - user.authTime > this.config.RECENT_AUTH_MAX_AGE) {
      throw new ForbiddenException('Sign in again to change how you sign in');
    }
  }

  /**
   * Locks the user's row for the transaction, so two concurrent changes to the same user's
   * accounts run one after the other (both can't remove "the other" method, for instance).
   */
  private async lockAccounts(userId: string, tx: Sql): Promise<AccountRow[]> {
    await tx`select id from "user" where id = ${userId} for no key update`;

    return this.accounts(userId, tx);
  }

  private accounts(userId: string, sql: Sql): Promise<AccountRow[]> {
    return sql<AccountRow[]>`
      select id, "providerId" as provider, "accountId" as "accountId", "createdAt" as "connectedAt"
      from account where "userId" = ${userId} order by "createdAt", id`;
  }

  /** How the user signs in changed: sign out every other session. */
  private async changed(user: CurrentUser): Promise<ConnectedAccount[]> {
    await this.refreshTokens.revokeOthers(user.id, user.sessionId);

    return this.list(user.id);
  }
}
