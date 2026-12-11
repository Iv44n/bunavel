import { inject } from '@bunavel/core';
import { Mount, type Mountable } from '@bunavel/http';
import { HEALTH_OPTIONS } from '../health.constants';
import { HealthCheckService } from '../health-check.service';
import { methodNotAllowed, toResponse } from '../utils/to-response';
import { healthPrefix } from '../utils/validate-options';

/** `GET <path>/ready`: the module's checks, 200 or 503. */
@Mount()
export class ReadinessMount implements Mountable {
  private readonly options = inject(HEALTH_OPTIONS);
  private readonly health = inject(HealthCheckService);
  readonly exact = true;
  get path(): string | null {
    const p = healthPrefix(this.options);

    return p === null ? null : `${p}/ready`;
  }
  async fetch(req: Request): Promise<Response> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed();

    return toResponse(await this.health.readiness(), req.method === 'HEAD');
  }
}
