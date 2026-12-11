import { RequestScope } from '@bunavel/core';
import type { HandlerEntry } from '../interfaces/handler-def.interface';

/**
 * Calls `call` with the handler's instance. A request-scoped (or bubbled) handler is
 * built in `scope`, or in a new scope that ends once the call settles. The call starts
 * synchronously; any throw comes back as a rejection.
 */
export async function invoke<R>(
  entry: HandlerEntry,
  scope: RequestScope | undefined,
  call: (instance: object) => R | Promise<R>,
): Promise<R> {
  const binding = entry.binding;

  if (!binding.scoped) return call(binding.instance);

  if (scope) return call(binding.get(scope));

  const own = new RequestScope();

  try {
    return await call(binding.get(own));
  } finally {
    await own.end();
  }
}
