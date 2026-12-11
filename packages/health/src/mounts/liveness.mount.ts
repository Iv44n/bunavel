import { inject } from '@bunavel/core';
import { Mount, type Mountable } from '@bunavel/http';
import { HEALTH_OPTIONS } from '../health.constants';
import { HealthCheckService } from '../health-check.service';
import { methodNotAllowed, toResponse } from '../utils/to-response';
import { healthPrefix } from '../utils/validate-options';

/** `GET <path>/live`: 200 while the process can answer at all. */
@Mount()
export class LivenessMount implements Mountable {
  private readonly options = inject(HEALTH_OPTIONS);
  private readonly health = inject(HealthCheckService);
  readonly exact = true;
  get path(): string | null {
    const p = healthPrefix(this.options);

    return p === null ? null : `${p}/live`;
  }
  fetch(req: Request): Response {
    if (req.method !== 'GET' && req.method !== 'HEAD') return methodNotAllowed();

    return toResponse(this.health.liveness(), req.method === 'HEAD');
  }
}
