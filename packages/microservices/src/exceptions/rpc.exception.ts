/**
 * An error to send to the client (Nest's `RpcException`). A string is sent as
 * `{ status: 'error', message }`, an object as it is. Any other error a handler throws is
 * logged and sent as `{ status: 'error', message: 'Internal server error' }`.
 *
 * `ClientProxy.send()` rejects with one too, holding what the server sent: `getError()`.
 */
export class RpcException extends Error {
  constructor(private readonly error: string | object) {
    super(messageOf(error));
    this.name = new.target.name;
  }

  getError(): string | object {
    return this.error;
  }
}

function messageOf(error: unknown): string {
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return 'Rpc Exception';
}

/** A payload failed the handler's schema: sent as `{ status: 'error', message, issues }`. */
export class RpcValidationException extends RpcException {
  constructor(readonly issues: Array<{ path: string; message: string }>) {
    super({ status: 'error', message: 'Validation failed', issues });
  }
}
