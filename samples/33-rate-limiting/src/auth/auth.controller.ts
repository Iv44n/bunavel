import { Controller, Post, UnauthorizedException } from 'bunavel';
import { Throttle } from 'bunavel/throttler';
import { CountByIp } from '../common/count-by-ip.decorator';
import { z } from 'zod';

const Credentials = z.object({ email: z.email(), password: z.string() });

@Controller('/auth')
export class AuthController {
  // Stricter than the defaults, against password guessing: 1 a second, 5 a minute, per IP.
  @Post('/login', { body: Credentials })
  @Throttle({ short: { limit: 1 }, long: { limit: 5 } })
  @CountByIp()
  login() {
    throw new UnauthorizedException('Wrong email or password');
  }
}
