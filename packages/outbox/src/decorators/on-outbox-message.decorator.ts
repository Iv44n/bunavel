import { ownList, readMeta } from '@bunavel/core/internal';
import type {
  HandlerDef,
  OnOutboxMessageOptions,
  OutboxHandlerContext,
} from '../interfaces/outbox-handler.interface';
import { HANDLERS, MAX_NAME_LENGTH } from '../outbox.constants';

type Handler<This, P> = (this: This, payload: P, context: OutboxHandlerContext<P>) => unknown;

/**
 * Handle outbox messages of `topic` in this process (Nest's `@OnOutboxMessage()`), on a
 * singleton provider method. The relay routes a message to the built-in `local` publisher
 * when a handler has its topic; every handler of the topic runs, concurrently. If any
 * throws, the message is retried, and handlers that already succeeded are skipped then (by
 * their inbox, keyed by `consumer`). The method gets `(payload, context)`.
 */
export function OnOutboxMessage<P = unknown>(topic: string, options: OnOutboxMessageOptions) {
  if (typeof topic !== 'string' || topic === '')
    throw new TypeError(`@OnOutboxMessage: topic must be a non-empty string, got ${String(topic)}`);
  if (typeof options !== 'object' || options === null)
    throw new TypeError('@OnOutboxMessage: options { consumer } are required');
  const { consumer, inbox = true } = options;
  if (typeof consumer !== 'string' || consumer === '' || consumer.length > MAX_NAME_LENGTH)
    throw new TypeError(
      `@OnOutboxMessage("${topic}"): consumer must be a non-empty string of at most ${MAX_NAME_LENGTH} characters`,
    );
  if (typeof inbox !== 'boolean')
    throw new TypeError(`@OnOutboxMessage("${topic}"): inbox must be a boolean`);
  return <This>(
    _value: Handler<This, P>,
    ctx: ClassMethodDecoratorContext<This, Handler<This, P>>,
  ) => {
    // Discovery calls instance methods by name, so these would be silently skipped.
    if (ctx.static || ctx.private)
      throw new TypeError(
        `@OnOutboxMessage can't be used on ${ctx.static ? 'static' : 'private'} method ${String(ctx.name)}: ` +
          'handlers are public instance methods',
      );
    const defs = ownList<HandlerDef>(ctx.metadata, HANDLERS);
    if (defs.some((d) => d.topic === topic && d.consumer === consumer && d.owner === ctx.metadata))
      throw new TypeError(
        `@OnOutboxMessage("${topic}", { consumer: "${consumer}" }) is declared twice on one class`,
      );
    defs.push({ key: ctx.name, topic, consumer, inbox, owner: ctx.metadata });
  };
}

export function getOutboxHandlers(target: Function): HandlerDef[] {
  return readMeta<HandlerDef[]>(target, HANDLERS) ?? [];
}
