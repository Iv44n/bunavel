import type { Server } from 'bun';
import type { Class } from '@bunavel/core';
import { readMeta } from '@bunavel/core/internal';
import { MOUNT } from '../http.constants';

/** A provider that serves a whole path prefix with a fetch-style handler. See @Mount(). */
export interface Mountable {
  /** Path prefix to serve; null disables the mount (for config-driven mounts). */
  readonly path: string | null;
  /** Serve only `path` and `path/`, not what's under it (like `app.mount(path, fetch, { exact: true })`). */
  readonly exact?: boolean;
  /** `server` is Bun's (a stand-in under `app.handle()`), e.g. for `server.timeout(req, 0)`. */
  fetch(req: Request, server: Server<unknown>): Response | Promise<Response>;
}

/**
 * Mark a provider as a mount: its `fetch` serves every method under `path`
 * and `path/*` (e.g. an auth server or a Hono app). Controller routes that
 * are more specific still win. Mounts bypass guards, interceptors and filters:
 * the mounted handler owns its own request handling.
 */
export function Mount() {
  return (_target: Class<Mountable>, ctx: ClassDecoratorContext) => {
    ctx.metadata[MOUNT] = true;
  };
}

export function isMount(target: Function): boolean {
  return readMeta<boolean>(target, MOUNT) === true;
}
