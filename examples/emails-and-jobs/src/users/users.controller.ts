import { Controller, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { ThrottlerGuard } from 'bunavel/throttler';
import { SignUpDto } from './dto/user.dto';
import { UsersService } from './users.service';

@Controller('/users')
export class UsersController {
  private readonly users = inject(UsersService);

  // Every sign-up sends an email, so it is rate limited per IP (see AppModule): the app can't be
  // used to flood someone's inbox.
  @Post('/', { body: SignUpDto })
  @UseGuards(ThrottlerGuard)
  signUp(ctx: Ctx<'/', { body: typeof SignUpDto }>) {
    ctx.status(201);

    return this.users.signUp(ctx.body);
  }
}
