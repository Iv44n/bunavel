import type {
  ResolvedThrottlerOptions,
  ThrottlerModuleOptions,
} from '../interfaces/throttler-module-options.interface';
import type { ThrottlerOptions } from '../interfaces/throttler-options.interface';
import { checkLimit } from './check-limit.util';
import { checkTtl } from './check-ttl.util';

export function resolveOptions(
  input: ThrottlerModuleOptions | ThrottlerOptions[],
): ResolvedThrottlerOptions {
  const options = Array.isArray(input) ? { throttlers: input } : input;

  if (!Array.isArray(options.throttlers) || options.throttlers.length === 0) {
    throw new Error(
      'ThrottlerModule: give at least one throttler, e.g. [{ limit: 10, ttl: 60_000 }]',
    );
  }

  const seen = new Set<string>();
  const throttlers = options.throttlers.map((t) => {
    const name = t.name ?? 'default';

    if (seen.has(name)) throw new Error(`ThrottlerModule: duplicate throttler name '${name}'`);

    seen.add(name);
    checkTtl(t.ttl, `ThrottlerModule '${name}'`);

    if (typeof t.limit !== 'function') checkLimit(t.limit, `ThrottlerModule '${name}'`);

    return { ...t, name };
  });
  const subnet = options.ipv6Subnet;

  if (
    subnet !== undefined &&
    subnet !== false &&
    !(Number.isInteger(subnet) && subnet >= 1 && subnet <= 128)
  ) {
    throw new RangeError(
      `ThrottlerModule: ipv6Subnet must be 1-128 or false, got ${String(subnet)}`,
    );
  }

  const trust = options.trustProxy;

  if (typeof trust === 'number' && !(Number.isInteger(trust) && trust >= 0)) {
    throw new RangeError(
      `ThrottlerModule: trustProxy must be a whole number of proxies, got ${trust}`,
    );
  }

  return { ...options, throttlers };
}
