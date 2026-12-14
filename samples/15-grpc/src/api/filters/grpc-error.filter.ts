import { status } from '@grpc/grpc-js';
import { Catch, type Context, type ExceptionFilter } from 'bunavel';
import { RpcConnectionError, RpcException } from 'bunavel/microservices';

const HTTP_STATUS: Partial<Record<number, number>> = {
  [status.INVALID_ARGUMENT]: 400,
  [status.NOT_FOUND]: 404,
  [status.UNAVAILABLE]: 503,
  [status.DEADLINE_EXCEEDED]: 504,
};

const SERVER_MESSAGES: Partial<Record<number, string>> = {
  502: 'The hero service failed',
  503: 'The hero service is unavailable',
  504: 'The hero service did not answer in time',
};

function grpcError(error: RpcException): { code?: number; message?: string } {
  const reply = error.getError();

  return typeof reply === 'object' ? reply : { message: reply };
}

/** Maps a failed gRPC call (an RpcException holding `{ code, message }`) to an HTTP answer. */
@Catch(RpcException, RpcConnectionError)
export class GrpcErrorFilter implements ExceptionFilter<Error> {
  catch(error: Error, ctx: Context) {
    const { code, message } = error instanceof RpcException ? grpcError(error) : {};
    const statusCode = error instanceof RpcException ? (code && HTTP_STATUS[code]) || 502 : 503;

    ctx.status(statusCode);

    // A 4xx passes the service's message on; a 5xx gets a message of its own, since grpc-js'
    // messages (UNAVAILABLE's names internal addresses) aren't for HTTP clients.
    return { statusCode, message: statusCode < 500 ? message : SERVER_MESSAGES[statusCode] };
  }
}
