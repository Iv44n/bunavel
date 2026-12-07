import { HttpException } from '@bunavel/http';
import { RpcException } from '../exceptions/rpc.exception';
import { UNKNOWN_EXCEPTION_MESSAGE } from '../microservices.constants';

const unknown = () => ({ status: 'error', message: UNKNOWN_EXCEPTION_MESSAGE });

/**
 * The `err` sent for an error no filter handled, as Nest's BaseRpcExceptionFilter builds it:
 * an RpcException's error (a string becomes `{ status: 'error', message }`), anything else
 * `{ status: 'error', message: 'Internal server error' }` and reported to `onUnknown`.
 * Unlike Nest, and on purpose, an HttpException (a service shared with HTTP routes throwing
 * NotFoundException) is sent as `{ status: 'error', statusCode, message, ... }`: its body is
 * what the HTTP client would see, so nothing more leaks than over HTTP.
 */
export function serializeError(error: unknown, onUnknown: (error: unknown) => void): unknown {
  if (error instanceof RpcException) {
    const err = error.getError();
    // An Error inside would be sent with its enumerable fields (request configs, secrets).
    if (err instanceof Error) {
      onUnknown(err);
      return unknown();
    }
    return typeof err === 'object' && err !== null ? err : { status: 'error', message: err };
  }
  if (error instanceof HttpException) {
    const body = typeof error.body === 'string' ? { message: error.body } : error.body;
    // The body first: it can't replace `status` or `statusCode`.
    return { ...body, status: 'error', statusCode: error.status };
  }
  onUnknown(error);
  return unknown();
}
