import { describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, type Ctx } from 'bunavel';
import { AuthGuard, AuthModule, JwtModule, JwtService, jwtAuthenticator } from 'bunavel/auth';

describe('jwtAuthenticator() without toUser', () => {
  test('the payload is the user, id from sub; without sub an id claim is kept', async () => {
    @Controller('/who')
    class WhoController {
      @Get('/')
      who(ctx: Ctx<'/'>) {
        return { id: ctx.user?.id ?? null };
      }
    }
    @Module({
      imports: [
        JwtModule.forRoot({ keys: [{ alg: 'HS256', key: 'w'.repeat(32) }] }),
        AuthModule.forRootAsync({
          inject: [JwtService],
          useFactory: (jwt: JwtService) => jwtAuthenticator(jwt),
        }),
      ],
      controllers: [WhoController],
    })
    class WhoModule {}
    const app = await Bunavel.create(WhoModule);

    app.useGlobalGuards(AuthGuard);
    const jwt = app.get(JwtService);

    expect(await (await app.handle('/who', bearer(await jwt.sign({ sub: 's1' })))).json()).toEqual({
      id: 's1',
    });
    expect(await (await app.handle('/who', bearer(await jwt.sign({ id: 'i1' })))).json()).toEqual({
      id: 'i1',
    });
    await app.close();
  });
});

function bearer(token: string): RequestInit {
  return { headers: { authorization: `Bearer ${token}` } };
}
