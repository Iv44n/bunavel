import type { Context } from '../context';
import type { ResponseSchema } from './interfaces/response-schemas.interface';
import { createSerializer } from './response-serializer';

type Finish = (value: unknown, ctx: Context) => Response;

/**
 * A route's last step with its `response` schema in front: the pipeline's value (after every
 * interceptor) is serialized, then turned into the Response. A sync schema adds no Promise; an
 * async one's failure (or the Response's) goes to `handleError`, as the route's own errors do.
 *
 * HEAD requests run it too, so a HEAD answers with the status and Content-Length its GET
 * would. That Bun serves HEAD with the GET route and drops the body is probed, not stated in
 * its routing docs, so it may change (test/response-schemas.test.ts covers it).
 */
export function withResponseSchema(
  spec: ResponseSchema,
  /** `Controller.handler`, for a boot error about the schema. */
  where: string,
  finish: Finish,
  handleError: (error: unknown, ctx: Context) => Response | Promise<Response>,
): (value: unknown, ctx: Context) => Response | Promise<Response> {
  const serialize = createSerializer(spec, where);

  return (value, ctx) => {
    const out = serialize(value, ctx);

    if (out instanceof Promise)
      return out.then((v) => finish(v, ctx)).catch((error: unknown) => handleError(error, ctx));

    return finish(out, ctx);
  };
}
