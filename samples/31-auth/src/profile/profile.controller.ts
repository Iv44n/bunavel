import { Controller, Get, type Ctx } from 'bunavel';
import { currentSession } from 'bunavel/auth/better-auth';

@Controller('/me')
export class ProfileController {
  // The user Better Auth's session resolved, and when that session expires.
  @Get('/')
  me(ctx: Ctx<'/'>) {
    const { id, email, name, role } = ctx.user!;

    return { id, email, name, role, expiresAt: currentSession(ctx)?.expiresAt };
  }
}
