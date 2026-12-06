import { SetMetadata } from '@bunavel/http';
import type { Decorator } from '../throttler.types';

export function many(pairs: Array<[unknown, unknown]>): Decorator {
  return (target, ctx) => {
    for (const [key, value] of pairs) SetMetadata(key, value)(target, ctx);
  };
}
