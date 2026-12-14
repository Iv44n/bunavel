import { Controller, Post, UnauthorizedException, UseGuards, inject, type Ctx } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { ThrottlerGuard } from 'bunavel/throttler';
import { SessionsService } from '../users/sessions.service';
import { UsersService } from '../users/users.service';
import { bearerToken } from '../users/utils/bearer-token';
import { SignInDto, SignUpDto } from './dto/credentials.dto';

@Controller('/auth')
export class AccountsController {
  private readonly users = inject(UsersService);
  private readonly sessions = inject(SessionsService);

  // ThrottlerGuard counts these per client IP: AUTH_RATE_LIMIT a minute, each route on its own.
  @Post('/signup', { body: SignUpDto })
  @UseGuards(ThrottlerGuard)
  async signUp(ctx: Ctx<'/signup', { body: typeof SignUpDto }>) {
    const user = await this.users.register(ctx.body.email, ctx.body.name, ctx.body.password);

    ctx.status(201);

    return { token: await this.sessions.create(user.id), user };
  }

  @Post('/signin', { body: SignInDto })
  @UseGuards(ThrottlerGuard)
  async signIn(ctx: Ctx<'/signin', { body: typeof SignInDto }>) {
    const user = await this.users.verify(ctx.body.email, ctx.body.password);

    // One answer for both cases, so the API doesn't reveal which emails have accounts.
    if (!user) throw new UnauthorizedException('Wrong email or password');

    return { token: await this.sessions.create(user.id), user };
  }

  /** Revokes the token, and ends the event streams it opened. */
  @Post('/signout')
  @UseGuards(AuthGuard)
  async signOut(ctx: Ctx<'/signout'>) {
    await this.sessions.revoke(bearerToken(ctx.headers)!);
    ctx.status(204);
  }
}
