import { Controller, Get, inject } from 'bunavel';
import { HealthCheckService, custom, diskCheck, memoryCheck } from 'bunavel/health';

const startedAt = Date.now();

/** An endpoint of your own, with checks the orchestrator's probes don't need. */
@Controller('/status')
export class StatusController {
  private readonly health = inject(HealthCheckService);
  // Built once: each indicator runs one at a time, keyed by the indicator object.
  private readonly checks = [
    memoryCheck({ heapUsed: '512mb', rss: '1gb' }),
    diskCheck({ path: '/', thresholdPercent: 0.95 }),
    custom('uptime', () => ({ seconds: Math.round((Date.now() - startedAt) / 1000) })),
  ];

  /** 200 or 503, with the result as the body. */
  @Get('/')
  status() {
    return this.health.respond(this.checks);
  }
}
