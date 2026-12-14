import { Controller, Get } from 'bunavel';

// No version declared: an unversioned route, served whatever version the request names.
@Controller('health')
export class HealthController {
  @Get('/')
  check() {
    return { status: 'ok' };
  }
}
