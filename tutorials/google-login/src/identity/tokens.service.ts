import { isAPIError } from 'better-auth/api';
import {
  ConflictException,
  Injectable,
  UnauthorizedException,
  inject,
  type RequestContext,
} from 'bunavel';
import { Sql } from 'bunavel/sql';
import { AppConfig } from '../config/app.config';
import type { SignInDto, SignUpDto } from './dto/credentials.dto';
import { AccessTokenClaims, type CurrentUser, type TokenPair } from './dto/tokens.dto';
import { BETTER_AUTH } from './identity.constants';
import type { RefreshGrant } from './interfaces/refresh-grant.interface';
import { RefreshTokensService } from './refresh-tokens.service';

const BEARER = /^bearer +(\S+)$/i;

interface User {
  id: string;
  email: string;
  name: string;
}

/**
 * Sign-up, sign-in and tokens. Better Auth checks credentials and signs access tokens (short
 * JWTs, verified on every request); RefreshTokensService keeps the refresh tokens.
 */
@Injectable()
export class TokensService {
  private readonly auth = inject(BETTER_AUTH);
  private readonly refreshTokens = inject(RefreshTokensService);
  private readonly sql = inject(Sql);
  private readonly config = inject(AppConfig);

  async signUp(input: SignUpDto): Promise<TokenPair> {
    const { user, token } = await this.auth.api.signUpEmail({ body: input });

    await this.dropBetterAuthSession(token);

    return this.startSession(user);
  }

  async signIn(input: SignInDto): Promise<TokenPair> {
    const { user, token } = await this.auth.api.signInEmail({ body: input });

    await this.dropBetterAuthSession(token);

    return this.startSession(user);
  }

  /**
   * Signs in with a Google ID token: the Google account's user, created on first sign-in. An
   * email that already has an account is refused until its owner connects Google.
   */
  async signInWithGoogle(idToken: string, nonce?: string): Promise<TokenPair> {
    const result = await this.auth.api
      .signInSocial({ body: { provider: 'google', idToken: { token: idToken, nonce } } })
      .catch((error: unknown) => {
        if (isAPIError(error) && error.body?.code === 'OAUTH_LINK_ERROR') {
          throw new ConflictException(
            'This email already has an account: sign in to it, then connect Google',
          );
        }

        throw error;
      });

    if (!('user' in result) || !result.token) throw new UnauthorizedException('Invalid ID token');

    await this.dropBetterAuthSession(result.token);

    return this.startSession(result.user);
  }

  async refresh(refreshToken: string): Promise<TokenPair> {
    const next = await this.refreshTokens.rotate(refreshToken);

    if (!next) throw new UnauthorizedException('Invalid or expired refresh token');

    const [user] = await this.sql<User[]>`
      select id, email, name from "user" where id = ${next.grant.userId}`;

    if (!user) throw new UnauthorizedException('Invalid or expired refresh token');

    return this.pair(user, next.grant, next.token);
  }

  /** Ends the sign-in behind a refresh token. Access tokens already issued run out on their own. */
  revoke(refreshToken: string): Promise<void> {
    return this.refreshTokens.revoke(refreshToken);
  }

  /** The user behind a valid access token, or null. Runs once per request, for AuthGuard. */
  async authenticate(ctx: RequestContext): Promise<CurrentUser | null> {
    const token = BEARER.exec(ctx.headers.get('authorization') ?? '')?.[1];

    if (!token) return null;

    // Checks the signature against the jwks table, then expiry, issuer and audience.
    const { payload } = await this.auth.api.verifyJWT({ body: { token } });
    const claims = AccessTokenClaims.safeParse(payload);

    if (!claims.success) return null;

    const { sub, email, name, sid, auth_time } = claims.data;

    return { id: sub, email, name, sessionId: sid, authTime: auth_time };
  }

  /** The public keys that verify access tokens, for other services. */
  jwks() {
    return this.auth.api.getJwks();
  }

  async startSession(user: User): Promise<TokenPair> {
    const { token, grant } = await this.refreshTokens.start(user.id);

    return this.pair(user, grant, token);
  }

  /**
   * Better Auth opens a session of its own on every sign-in. The API doesn't use it (its
   * refresh tokens are its own), so it is deleted right away rather than left valid.
   */
  async dropBetterAuthSession(token: string | null): Promise<void> {
    if (token) await this.sql`delete from "session" where token = ${token}`;
  }

  private async pair(user: User, grant: RefreshGrant, refreshToken: string): Promise<TokenPair> {
    const { token } = await this.auth.api.signJWT({
      body: {
        payload: {
          iat: Math.floor(Date.now() / 1000),
          sub: user.id,
          email: user.email,
          name: user.name,
          sid: grant.sessionId,
          auth_time: Math.floor(grant.authTime.getTime() / 1000),
        },
      },
    });

    return {
      tokenType: 'Bearer',
      accessToken: token,
      expiresIn: this.config.ACCESS_TOKEN_TTL,
      refreshToken,
    };
  }
}
