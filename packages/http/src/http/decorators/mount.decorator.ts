import type { Server } from 'bun';
import type { Class } from '@bunavel/core';
import { readMeta } from '@bunavel/core/internal';
import type { Context } from '../context';
import { MOUNT } from '../http.constants';

/** A provider that serves a whole path prefix with a fetch-style handler. See @Mount(). */
export interface Mountable {
  /** Path prefix to serve; null disables the mount (for config-driven mounts). */
  readonly path: string | null;
  /** Serve only `path` and `path/`, not what's under it (like `app.mount(path, fetch, { exact: true })`). */
  readonly exact?: boolean;
  /** `false`: requests here aren't observed (no access log line, span or request metric), as a metrics scrape. */
  readonly observe?: boolean;
  /**
   * `server` is Bun's (a stand-in under `app.handle()`), e.g. for `server.timeout(req, 0)`.
   * When middleware ran on the request, `ctx` is the Context it saw (`ctx.user`, `ctx.state`,
   * `ctx.requestId`); otherwise undefined.
   */
  fetch(req: Request, server: Server<unknown>, ctx?: Context): Response | Promise<Response>;
  /**
   * Takes over WebSocket upgrade requests (a GET with `Upgrade: websocket`) under `path`,
   * before middleware, as on gateways. Return undefined once `server.upgrade()` succeeded,
   * or a Response to refuse. Without it, upgrades reach `fetch` like any request.
   */
  upgrade?(
    req: Request,
    server: Server<unknown>,
  ): Response | undefined | Promise<Response | undefined>;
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
