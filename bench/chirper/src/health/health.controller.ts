import { Controller, Get } from 'bunavel';

/** The readiness probe: 200 with an empty body and no content type. */
@Controller('/up')
export class HealthController {
  @Get('/')
  up() {
    return new Response(null, { status: 200 });
  }
}
