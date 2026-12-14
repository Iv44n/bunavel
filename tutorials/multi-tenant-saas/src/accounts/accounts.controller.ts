import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { Public } from 'bunavel/auth';
import { Throttle } from 'bunavel/throttler';
import { authLimit } from '../config/rate-limits';
import { SessionsService } from '../sessions/sessions.service';
import { AccountsService } from './accounts.service';
import { LoginBody, SignupBody } from './dto/account.dto';

@Controller('/auth')
export class AccountsController {
  private readonly accounts = inject(AccountsService);
  private readonly sessions = inject(SessionsService);

  @Post('/signup', { body: SignupBody })
  @Public()
  @Throttle({ default: authLimit })
  signup(ctx: Ctx<'/signup', { body: typeof SignupBody }>) {
    ctx.status(201);

    return this.accounts.signup(ctx.body);
  }

  @Post('/login', { body: LoginBody })
  @Public()
  @Throttle({ default: authLimit })
  login(ctx: Ctx<'/login', { body: typeof LoginBody }>) {
    return this.accounts.login(ctx.body);
  }

  @Post('/logout')
  async logout(ctx: Ctx<'/logout'>) {
    await this.sessions.revoke(ctx);
    ctx.status(204);
  }

  @Get('/me')
  me(ctx: Ctx<'/me'>) {
    return ctx.user;
  }
}
