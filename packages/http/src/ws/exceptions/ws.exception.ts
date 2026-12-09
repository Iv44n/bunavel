/**
 * An error a gateway answers with an `exception` event: thrown from a handler, guard,
 * interceptor or filter, it reaches the sender as
 * `{ event: 'exception', data: { status: 'error', message, ...fields }, id? }`.
 *
 *   throw new WsException('Room is full');
 *   throw new WsException({ message: 'Room is full', code: 'ROOM_FULL', room });
 */
export class WsException extends Error {
  constructor(readonly error: string | ({ message: string } & Record<string, unknown>)) {
    super(typeof error === 'string' ? error : error.message);
    this.name = 'WsException';
  }

  getError(): string | ({ message: string } & Record<string, unknown>) {
    return this.error;
  }
}
