import type { Context } from 'bunavel';

/** How often each route's handler ran, and a gate slow routes wait on; reset per test. */
export const t = {
  runs: new Map<string, number>(),
  gate: undefined as Promise<void> | undefined,
};

export const run = (name: string) => {
  const n = (t.runs.get(name) ?? 0) + 1;

  t.runs.set(name, n);

  return n;
};

export const runs = (name: string) => t.runs.get(name) ?? 0;

/** Sets ctx.user from the bearer token: guards run before the cache keys the request. */
export class AsUser {
  canActivate(ctx: Context) {
    const auth = ctx.req.headers.get('authorization') ?? ctx.req.headers.get('x-user');

    if (auth) ctx.user = { id: auth.replace('Bearer ', '') } as never;

    return true;
  }
}
