import { Catch, type Context, type ExceptionFilter } from 'bunavel';
import { RpcConnectionError, RpcException, RpcTimeoutError } from 'bunavel/microservices';

/**
 * Turns what a call to fulfillment rejects with into an HTTP answer: 504 when it doesn't
 * answer in time, 503 when the broker can't be reached, 502 when the worker answered an error.
 */
@Catch(RpcException, RpcConnectionError, RpcTimeoutError)
export class RpcErrorFilter implements ExceptionFilter<Error> {
  catch(error: Error, ctx: Context) {
    const [statusCode, message] =
      error instanceof RpcTimeoutError
        ? [504, 'Fulfillment did not answer in time']
        : error instanceof RpcConnectionError
          ? [503, 'Fulfillment is unavailable']
          : [502, 'Fulfillment failed'];

    ctx.status(statusCode);

    return { statusCode, message };
  }
}
