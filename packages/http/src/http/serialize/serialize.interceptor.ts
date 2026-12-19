import type { InterceptorNext } from '@bunavel/core';
import type { Context } from '../context';
import type { Interceptor } from '../interfaces/interceptor.interface';
import type { ResponseSchema } from './interfaces/response-schemas.interface';
import { createSerializer, type ResponseSerializer } from './response-serializer';

/**
 * Runs the result of everything inside it (inner interceptors, the handler) through a response
 * schema, at its own place in the interceptor chain. `@Serialize()` registers one; it can also
 * be used directly, e.g. globally: `app.useGlobalInterceptors(new SerializeInterceptor(Schema))`.
 * Only HTTP routes' results are serialized: an @Sse() route's events, and GraphQL, WebSocket
 * and microservice calls a global interceptor also sees, pass through untouched.
 */
export class SerializeInterceptor implements Interceptor {
  private readonly serialize: ResponseSerializer;

  constructor(
    readonly schema: ResponseSchema,
    /** Names where it was declared in a boot error about the schema. */
    where = 'SerializeInterceptor',
  ) {
    this.serialize = createSerializer(schema, where);
  }

  intercept(ctx: Context, next: InterceptorNext): Promise<unknown> {
    return next().then((value) => this.serialize(value, ctx));
  }
}
