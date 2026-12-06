import { inject } from '@bunavel/core';
import { Mount, type Mountable } from '@bunavel/http';
import { AUTH_OPTIONS } from './auth.constants';

/** Mounts `options.mount` (if any) via the app's mount mechanism. */
@Mount()
export class AuthMount implements Mountable {
  private readonly options = inject(AUTH_OPTIONS);
  get path(): string | null {
    return this.options.mount?.path ?? null;
  }
  fetch(req: Request) {
    return this.options.mount!.fetch(req);
  }
}
