import { Controller, Get } from 'bunavel';
import { SkipThrottle } from 'bunavel/throttler';

/** Load balancers poll this: never limited. */
@Controller('/health')
@SkipThrottle()
export class HealthController {
  @Get('/')
  health() {
    return { status: 'ok' };
  }
}
