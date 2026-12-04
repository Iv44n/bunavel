// Typechecked by tsconfig.types.json, without any Register augmentation:
// the untyped mode (plain-string abilities, unknown ctx.user) must compile.
import { Controller, Get, type Ctx } from 'bunavel';
import { Can, type Gate } from 'bunavel/auth';
import { HasAdminPermission, HasPermission, currentSession } from 'bunavel/auth/better-auth';

@Controller('/x')
export class Untyped {
  @Get('/')
  @Can('anything')
  a(ctx: Ctx<'/'>) {
    const user: unknown = ctx.user;
    return user;
  }

  @Get('/b')
  @Can('post.update', async () => [{ id: 1 }])
  b() {}

  @Get('/d')
  @HasPermission({ anything: ['goes'] })
  @HasAdminPermission({ user: ['ban'] })
  d(ctx: Ctx<'/d'>) {
    const session: unknown = currentSession(ctx);
    return session;
  }

  async c(gate: Gate, ctx: Ctx<'/'>) {
    await gate.authorize(ctx, 'whatever', 1, 'two');
    await gate.allows(ctx, 'no-args');
  }
}
