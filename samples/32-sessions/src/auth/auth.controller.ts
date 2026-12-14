import { Controller, Post, UnauthorizedException, inject, type Ctx } from 'bunavel';
import { login, logout, session } from 'bunavel/session';
import { UsersService } from '../users/users.service';
import { Credentials } from './dto/credentials.dto';

@Controller('/auth')
export class AuthController {
  private readonly users = inject(UsersService);

  @Post('/login', { body: Credentials })
  async login(ctx: Ctx<'/login', { body: typeof Credentials }>) {
    const user = await this.users.verify(ctx.body.email, ctx.body.password);

    if (!user) throw new UnauthorizedException('Wrong email or password');

    // Flashed before login(): login() calls regenerate(), which replaces the session record,
    // and a flash already queued is carried into the new one.
    await session(ctx).flash('info', `Welcome back, ${user.name}`);
    // A new session id (against session fixation), keeping the data and flash messages, so
    // the cart survives.
    await login(ctx, user.id);

    return { signedIn: true };
  }

  @Post('/logout')
  async logout(ctx: Ctx<'/logout'>) {
    // Removes the session from the store and clears the cookie.
    await logout(ctx);

    return { signedIn: false };
  }
}
