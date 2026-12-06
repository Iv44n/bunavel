import { Context, type RequestContext } from '@bunavel/http';

export function isRequestContext(value: unknown): value is RequestContext {
  return value instanceof Context;
}
