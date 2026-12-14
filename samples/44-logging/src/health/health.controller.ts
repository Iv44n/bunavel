import { Controller, Get } from 'bunavel';

/** Polled by the load balancer, so it is left out of the access log (see accessLog.http.skip). */
@Controller('/health')
export class HealthController {
  @Get('/')
  check() {
    return { status: 'ok' };
  }
}
