import { describe, expect, test } from 'bun:test';
import type { RequestContext } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { Test } from 'bunavel/testing';
import { AppConfig } from '../src/config/app.config';
import { BETTER_AUTH } from '../src/identity/identity.constants';
import { RefreshTokensService } from '../src/identity/refresh-tokens.service';
import { TokensService } from '../src/identity/tokens.service';

const claims = {
  sub: 'u1',
  email: 'ada@example.com',
  name: 'Ada',
  sid: 's1',
  auth_time: 1700000000,
};

// No database: Better Auth is replaced by a fake that knows two tokens.
const fakeAuth = {
  api: {
    verifyJWT: async ({ body }: { body: { token: string } }) => ({
      payload: body.token === 'good' ? claims : body.token === 'odd' ? { sub: 'u1' } : null,
    }),
  },
};

const ctxWith = (authorization?: string) =>
  ({ headers: new Headers(authorization ? { authorization } : {}) }) as RequestContext;

describe('TokensService.authenticate', () => {
  test('turns a verified access token into ctx.user; anything else is anonymous', async () => {
    await using app = await Test.createTestingModule({
      providers: [
        TokensService,
        { provide: BETTER_AUTH, useValue: fakeAuth },
        { provide: RefreshTokensService, useValue: {} },
        { provide: Sql, useValue: {} },
        { provide: AppConfig, useValue: { ACCESS_TOKEN_TTL: 900 } },
      ],
    }).compile();
    const tokens = app.get(TokensService);

    expect(await tokens.authenticate(ctxWith('Bearer good'))).toEqual({
      id: 'u1',
      email: 'ada@example.com',
      name: 'Ada',
      sessionId: 's1',
      authTime: 1700000000,
    });
    expect(await tokens.authenticate(ctxWith('bearer good'))).not.toBeNull();
    expect(await tokens.authenticate(ctxWith())).toBeNull();
    expect(await tokens.authenticate(ctxWith('Basic abc'))).toBeNull();
    expect(await tokens.authenticate(ctxWith('Bearer bad'))).toBeNull();
    // A verified token without the claims the API needs.
    expect(await tokens.authenticate(ctxWith('Bearer odd'))).toBeNull();
  });
});
