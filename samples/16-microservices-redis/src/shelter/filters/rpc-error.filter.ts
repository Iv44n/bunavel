import { Catch, type Context, type ExceptionFilter } from 'bunavel';
import { RpcConnectionError, RpcException, RpcTimeoutError } from 'bunavel/microservices';

/** The service's error reply, read as an HTTP status and message when it holds them. */
function readReply(reply: string | object): { statusCode: number; message?: string } {
  if (typeof reply !== 'object' || reply === null) return { statusCode: 502 };

  const code = 'statusCode' in reply ? reply.statusCode : undefined;
  const message =
    'message' in reply && typeof reply.message === 'string' ? reply.message : undefined;
  const isHttpError =
    typeof code === 'number' && Number.isInteger(code) && code >= 400 && code <= 599;

  return isHttpError ? { statusCode: code, message } : { statusCode: 502 };
}

/**
 * Turns what a client call rejects with into an HTTP answer: the service's own status code
 * (an HttpException thrown there replies its `statusCode`), 502 for any other error reply, 503
 * when the service can't be reached, and 504 when it doesn't answer in time.
 */
@Catch(RpcException, RpcConnectionError, RpcTimeoutError)
export class RpcErrorFilter implements ExceptionFilter<Error> {
  catch(error: Error, ctx: Context) {
    if (error instanceof RpcException) {
      const { statusCode, message } = readReply(error.getError());

      ctx.status(statusCode);

      return { statusCode, message: message ?? 'The cats service failed' };
    }

    if (error instanceof RpcTimeoutError) {
      ctx.status(504);

      return { statusCode: 504, message: 'The cats service did not answer in time' };
    }

    ctx.status(503);

    return { statusCode: 503, message: 'The cats service is unavailable' };
  }
}
