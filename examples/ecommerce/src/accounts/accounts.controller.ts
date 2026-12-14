import { Controller, Get, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { Public } from 'bunavel/auth';
import { ThrottlerGuard } from 'bunavel/throttler';
import { AccountsService, bearerToken } from './accounts.service';
import { currentUser } from './current-user';
import { LoginDto, RegisterDto } from './dto/accounts.dto';

@Controller('/auth')
export class AccountsController {
  private readonly accounts = inject(AccountsService);

  @Post('/register', { body: RegisterDto })
  @Public()
  @UseGuards(ThrottlerGuard) // rate-limited per client IP: see auth-rate-limit.ts
  register(ctx: Ctx<'/register', { body: typeof RegisterDto }>) {
    ctx.status(201);

    return this.accounts.register(ctx.body);
  }

  @Post('/login', { body: LoginDto })
  @Public()
  @UseGuards(ThrottlerGuard)
  login(ctx: Ctx<'/login', { body: typeof LoginDto }>) {
    return this.accounts.login(ctx.body);
  }

  @Post('/logout')
  async logout(ctx: Ctx<'/logout'>) {
    await this.accounts.logout(bearerToken(ctx.headers.get('authorization'))!);
  }

  @Get('/me')
  me(ctx: Ctx<'/me'>) {
    return currentUser(ctx);
  }
}
