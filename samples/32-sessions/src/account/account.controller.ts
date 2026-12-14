import { Controller, Get, UseGuards, type Ctx } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { session } from 'bunavel/session';

/** Signed-in users only: AuthGuard answers 401 when the session holds no user. */
@Controller('/account')
@UseGuards(AuthGuard)
export class AccountController {
  @Get('/')
  async show(ctx: Ctx<'/'>) {
    // Flash messages are read once: a second request no longer sees them.
    return { user: ctx.user, messages: await session(ctx).flashes('info') };
  }
}
