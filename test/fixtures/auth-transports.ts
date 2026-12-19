// Shared by the auth-transports tests: two users, a JWT-backed AuthModule, an ability, and a
// stand-in for Better Auth that reads the same credentials (so @HasPermission can be tested
// without a database). The test suite's Register (see auth.test.ts) types the user and the
// abilities: 'report.export' takes a format.
import { Injectable, Module, inject, type User } from 'bunavel';
import { AuthModule, Gate, JwtModule, JwtService, jwtAuthenticator } from 'bunavel/auth';
import { BetterAuthModule, type BetterAuthLike } from 'bunavel/auth/better-auth';

export const KEY = 'a-shared-secret-of-thirty-two-bytes!';
export const jwt = new JwtService({ keys: [{ alg: 'HS256', key: KEY }] });

/** ada is an admin, bob a member. */
export const USERS = {
  ada: { id: 'ada', email: 'ada@x.io', role: 'admin' },
  bob: { id: 'bob', email: 'bob@x.io', role: 'member' },
} as const satisfies Record<string, User>;

export type Name = keyof typeof USERS;

export const tokenFor = (name: Name): Promise<string> =>
  jwt.sign({ sub: USERS[name].id, email: USERS[name].email, role: USERS[name].role });

export const idOf = (user: User | undefined): string | null => user?.id ?? null;

/** Anyone signed in may export CSV; only admins PDF. */
@Injectable()
export class ExportAbility {
  constructor() {
    inject(Gate).define(
      'report.export',
      (user, format) => format === 'csv' || user.role === 'admin',
    );
  }
}

/** JWTs (bearer header, the `token` cookie, or the `access_token` query on WebSocket upgrades). */
@Module({
  imports: [
    JwtModule.forRoot({ keys: [{ alg: 'HS256', key: KEY }] }),
    AuthModule.forRootAsync({
      inject: [JwtService],
      useFactory: (service: JwtService) =>
        jwtAuthenticator(service, { cookie: 'token', query: 'access_token' }),
    }),
  ],
  providers: [ExportAbility],
})
export class JwtAuthModule {}

/** A session id from `Authorization: Bearer <id>` or the `session` cookie. */
function sessionOf(headers: Headers | undefined): User | undefined {
  const bearer = /^Bearer (\w+)$/.exec(headers?.get('authorization') ?? '')?.[1];
  const cookie = /(?:^|; )session=(\w+)/.exec(headers?.get('cookie') ?? '')?.[1];
  const id = bearer ?? cookie;

  return id === 'ada' || id === 'bob' ? USERS[id] : undefined;
}

/** What BetterAuthPermissions asks: admins hold every organization permission. */
export const fakeBetterAuth: BetterAuthLike = {
  handler: async () => new Response(null, { status: 404 }),
  options: { basePath: '/api/auth' },
  api: {
    async getSession({ headers }) {
      const user = sessionOf(headers);

      return {
        headers: new Headers(),
        response: user ? { user: { ...user }, session: { id: `s-${user.id}` } } : null,
      };
    },
    async hasPermission({ headers }) {
      return { success: sessionOf(headers)?.role === 'admin' };
    },
  },
};

@Module({ imports: [BetterAuthModule.forRoot({ auth: fakeBetterAuth })] })
export class FakeBetterAuthModule {}
