import type { WritePacket } from '../interfaces/packet.interface';
import type { ReplyFn } from '../interfaces/transport.interface';
import { UNKNOWN_EXCEPTION_MESSAGE } from '../microservices.constants';
import { isThenable } from '../utils/is-async-iterable';
import { ReplyClosedError, ReplySerializationError } from './reply-errors';

/** Where reply failures are logged. */
export interface ReplyLogger {
  error(message: string, error?: unknown): void;
}

/** Sends a reply; a failure to is logged, not thrown. */
export function safeReply(logger: ReplyLogger, reply: ReplyFn, packet: WritePacket): void {
  try {
    const out = reply(packet);

    if (isThenable(out)) Promise.resolve(out).catch((e: unknown) => replyFailed(logger, '', e));
  } catch (error) {
    replyFailed(logger, '', error);
  }
}

/**
 * A reply could not be sent: logged, unless the peer went away (nothing to answer, and
 * nothing the app did wrong). A value JSON can't hold (a BigInt, a cycle) is answered with
 * an error, so the client doesn't time out.
 */
export function replyFailed(
  logger: ReplyLogger,
  route: string,
  error: unknown,
  reply?: ReplyFn,
  id?: string | number,
): void {
  if (error instanceof ReplyClosedError) return;

  logger.error(`Could not reply${route ? ` to "${route}"` : ''}`, error);

  if (error instanceof ReplySerializationError && reply && id !== undefined)
    safeReply(logger, reply, {
      err: { status: 'error', message: UNKNOWN_EXCEPTION_MESSAGE },
      isDisposed: true,
      id,
    });
}
