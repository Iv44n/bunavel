import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Injectable, Module, inject, type Ctx } from 'bunavel';
import {
  AuthGuard,
  AuthModule,
  Can,
  Gate,
  JwtModule,
  JwtService,
  Public,
  Roles,
  jwtAuthenticator,
  type JwtPayload,
} from 'bunavel/auth';
import {
  BETTER_AUTH,
  BetterAuthPermissions,
  HasPermission,
  type BetterAuthLike,
} from 'bunavel/auth/better-auth';
import * as jose from 'jose';

type Claims = JwtPayload & { sub: string; email: string; role?: 'admin' | 'member' };

@Controller('/me')
class MeController {
  private readonly gate = inject(Gate);

  // Public, so AuthGuard lets anonymous requests reach the Gate and the permission guard.
  @Get('/gate')
  @Public()
  async gated(ctx: Ctx<'/gate'>) {
    await this.gate.authorize(ctx, 'dashboard.view');

    return { ok: true };
  }

  @Get('/permission')
  @Public()
  @HasPermission({ project: ['delete'] })
  permitted() {
    return { ok: true };
  }

  @Get('/')
  me(ctx: Ctx<'/'>) {
    return { id: ctx.user?.id };
  }

  @Get('/public')
  @Public()
  open(ctx: Ctx<'/public'>) {
    return { viewer: ctx.user?.id ?? null };
  }

  @Get('/dashboard')
  @Can('dashboard.view')
  dashboard() {
    return { ok: true };
  }

  @Get('/admin')
  @Roles('admin')
  admin() {
    return { ok: true };
  }
}

@Injectable()
class ConfigService {
  readonly secret = 'a-config-secret-of-thirty-two-bytes';
}

@Module({ providers: [ConfigService], exports: [ConfigService] })
class ConfigModule {}

// Never reached: HasPermission answers 401 before asking Better Auth.
const betterAuthStub: BetterAuthLike = {
  handler: () => Promise.resolve(new Response(null, { status: 404 })),
  api: { getSession: () => Promise.resolve(null) },
  options: {},
};

const signingKey = await jose.generateKeyPair('EdDSA', { extractable: true });

async function boot(jwtModule: ReturnType<typeof JwtModule.forRoot>) {
  @Module({
    imports: [
      jwtModule,
      AuthModule.forRootAsync({
        inject: [JwtService],
        useFactory: (jwt: JwtService) =>
          jwtAuthenticator<Claims>(jwt, {
            cookie: 'access_token',
            realm: 'api',
            toUser: (claims) =>
              claims.email === 'banned@x.io'
                ? null
                : { id: claims.sub, email: claims.email, role: claims.role },
          }),
      }),
    ],
    providers: [{ provide: BETTER_AUTH, useValue: betterAuthStub }, BetterAuthPermissions],
    controllers: [MeController],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  app.useGlobalGuards(AuthGuard);
  app.get(Gate).define('dashboard.view', (user) => user.role === 'admin');

  return app;
}

describe('JwtModule with AuthModule and AuthGuard', () => {
  let app: Awaited<ReturnType<typeof boot>>;
  let jwt: JwtService;

  beforeAll(async () => {
    app = await boot(
      JwtModule.forRoot({
        keys: [{ kid: 'main', alg: 'EdDSA', key: signingKey }],
        issuer: 'https://api.example',
        jwksPath: '/.well-known/jwks.json',
      }),
    );
    jwt = app.get(JwtService);
  });

  afterAll(() => app.close());

  test('a valid bearer token becomes ctx.user', async () => {
    const token = await jwt.sign({ sub: 'u1', email: 'ada@x.io' });
    const res = await app.handle('/me', bearer(token));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'u1' });
  });

  test('no token: 401 with a bare Bearer challenge', async () => {
    const res = await app.handle('/me');

    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer realm="api"');
  });

  test('an invalid token: 401 invalid_token saying why', async () => {
    const expired = await jwt.sign({ sub: 'u1', email: 'a' }, { expiresIn: 0 });
    const res = await app.handle('/me', bearer(expired));

    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(
      'Bearer realm="api", error="invalid_token", error_description="The token has expired"',
    );
    expect(await res.json()).toMatchObject({ error: 'invalid_token' });

    const other = new JwtService({ keys: [{ alg: 'HS256', key: 'z'.repeat(32) }] });
    const forged = await app.handle('/me', bearer(await other.sign({ sub: 'u1' })));

    expect(forged.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  test('@Public() routes stay open to anonymous and invalid tokens, and see valid ones', async () => {
    expect(await (await app.handle('/me/public')).json()).toEqual({ viewer: null });
    expect(await (await app.handle('/me/public', bearer('not.a.token'))).json()).toEqual({
      viewer: null,
    });

    const token = await jwt.sign({ sub: 'u7', email: 'x' });

    expect(await (await app.handle('/me/public', bearer(token))).json()).toEqual({
      viewer: 'u7',
    });
  });

  test('@Roles() reads the role claim through toUser', async () => {
    const member = await jwt.sign({ sub: 'u1', email: 'a', role: 'member' });
    const admin = await jwt.sign({ sub: 'u2', email: 'b', role: 'admin' });

    expect((await app.handle('/me/admin', bearer(member))).status).toBe(403);
    expect((await app.handle('/me/admin', bearer(admin))).status).toBe(200);
    expect(
      (await app.handle('/me/admin', bearer('x.y.z'))).headers.get('www-authenticate'),
    ).toContain('invalid_token');
  });

  test('Gate.authorize() and @HasPermission() answer with the same Bearer challenge', async () => {
    for (const path of ['/me/gate', '/me/permission']) {
      const anonymous = await app.handle(path);

      expect(anonymous.status).toBe(401);
      expect(anonymous.headers.get('www-authenticate')).toBe('Bearer realm="api"');

      const invalid = await app.handle(path, bearer('x.y.z'));

      expect(invalid.status).toBe(401);
      expect(invalid.headers.get('www-authenticate')).toContain('error="invalid_token"');
    }
  });

  test('the Gate sees the same user', async () => {
    const member = await jwt.sign({ sub: 'u1', email: 'a', role: 'member' });
    const admin = await jwt.sign({ sub: 'u2', email: 'b', role: 'admin' });

    expect((await app.handle('/me/dashboard')).status).toBe(401);
    expect((await app.handle('/me/dashboard', bearer(member))).status).toBe(403);
    expect((await app.handle('/me/dashboard', bearer(admin))).status).toBe(200);
  });

  test('toUser returning null makes the request anonymous', async () => {
    const token = await jwt.sign({ sub: 'u3', email: 'banned@x.io' });

    expect((await app.handle('/me', bearer(token))).status).toBe(401);
  });

  test('the token can come from a cookie', async () => {
    const token = await jwt.sign({ sub: 'u4', email: 'c' });
    const res = await app.handle('/me', { headers: { cookie: `access_token=${token}` } });

    expect(await res.json()).toEqual({ id: 'u4' });
  });

  test('a malformed Authorization header is no token', async () => {
    const res = await app.handle('/me', { headers: { authorization: 'Basic dTpw' } });

    expect(res.headers.get('www-authenticate')).toBe('Bearer realm="api"');
  });

  test('the JWKS is served at jwksPath, and verifies our tokens elsewhere', async () => {
    const res = await app.handle('/.well-known/jwks.json');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/jwk-set+json');

    const set = (await res.json()) as jose.JSONWebKeySet;

    expect(set.keys).toHaveLength(1);
    expect(set.keys[0]).toMatchObject({ kid: 'main', alg: 'EdDSA', use: 'sig', kty: 'OKP' });
    expect(set.keys[0]!.d).toBeUndefined();

    const token = await jwt.sign({ sub: 'u1' });
    const { payload } = await jose.jwtVerify(token, jose.createLocalJWKSet(set), {
      issuer: 'https://api.example',
    });

    expect(payload.sub).toBe('u1');
    expect((await app.handle('/.well-known/jwks.json', { method: 'POST' })).status).toBe(405);
  });
});

describe('JwtModule.forRootAsync', () => {
  test('options from injected providers; keys checked at boot', async () => {
    const app = await boot(
      JwtModule.forRootAsync({
        imports: [ConfigModule],
        inject: [ConfigService],
        useFactory: (config: ConfigService) => ({ keys: [{ alg: 'HS256', key: config.secret }] }),
      }),
    );
    const jwt = app.get(JwtService);
    const token = await jwt.sign({ sub: 'u1', email: 'a' });

    expect(await (await app.handle('/me', bearer(token))).json()).toEqual({ id: 'u1' });
    // No jwksPath: nothing is mounted.
    expect((await app.handle('/.well-known/jwks.json')).status).toBe(404);
    await app.close();

    await expect(
      boot(JwtModule.forRoot({ keys: [{ alg: 'HS256', key: 'too-short' }] })),
    ).rejects.toThrow('HS256 needs at least 32');
  });
});

function bearer(token: string): RequestInit {
  return { headers: { authorization: `Bearer ${token}` } };
}
