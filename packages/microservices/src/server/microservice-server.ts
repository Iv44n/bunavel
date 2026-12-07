import { RequestScope } from '@bunavel/core';
import { RpcContext } from '../context/rpc.context';
import type { WritePacket } from '../interfaces/packet.interface';
import type {
  MessageDispatcher,
  ReplyFn,
  ServerTransport,
} from '../interfaces/transport.interface';
import {
  MAX_PACKET_ID_LENGTH,
  NO_MESSAGE_HANDLER,
  noEventHandler,
  SHUTTING_DOWN_MESSAGE,
  UNKNOWN_EXCEPTION_MESSAGE,
} from '../microservices.constants';
import type { CompiledHandler, Outcome } from '../pipeline/pipeline.types';
import { isThenable } from '../utils/is-async-iterable';
import { routeFromWire } from '../utils/transform-pattern';
import type { HandlerRegistry } from './handler-registry';
import { InFlight } from './in-flight';
import { ReplyClosedError, ReplySerializationError } from './reply-errors';
import { drainEvent, sendReplies } from './send-replies';

export { ReplyClosedError, ReplySerializationError } from './reply-errors';

export interface ServerLogger {
  error(message: string, error?: unknown): void;
  warn(message: string): void;
}

const validId = (id: unknown): id is string | number =>
  (typeof id === 'number' && Number.isFinite(id)) ||
  (typeof id === 'string' && id.length <= MAX_PACKET_ID_LENGTH);

/**
 * One microservice server: routes the packets its transport decodes to compiled handlers,
 * writes their replies, and counts them in flight so close() can drain. Joins the app's
 * lifecycle: it drains in beforeApplicationShutdown (connections and the app's providers
 * are still open) and closes its transport in onApplicationShutdown.
 */
export class MicroserviceServer implements MessageDispatcher {
  private readonly inflight = new InFlight();
  private state: 'idle' | 'listening' | 'draining' | 'closed' = 'idle';
  private closing: Promise<void> | undefined;
  private draining: Promise<void> | undefined;

  constructor(
    readonly transport: ServerTransport,
    private readonly handlers: HandlerRegistry,
    private readonly logger: ServerLogger,
    private readonly drainTimeout: number,
    /**
     * Drain in onApplicationShutdown, after the HTTP server stopped, instead of in
     * beforeApplicationShutdown: for an in-process server in a hybrid app, whose own HTTP
     * requests still in flight may call it.
     */
    private readonly drainAfterHttp = false,
  ) {}

  /** Handlers (and their replies) still running. */
  get inFlight(): number {
    return this.inflight.size;
  }

  get listening(): boolean {
    return this.state === 'listening';
  }

  async listen(): Promise<void> {
    if (this.state !== 'idle')
      throw new Error(`${this.transport.name} microservice already started`);
    this.state = 'listening';
    try {
      await this.transport.listen(this, this.handlers.routes());
    } catch (error) {
      this.state = 'idle';
      throw error;
    }
  }

  hasMessageHandler(route: string): boolean {
    return this.handlers.get(route)?.message !== undefined;
  }

  dispatch(raw: unknown, context: (pattern: string) => object, reply: ReplyFn): void {
    if (typeof raw !== 'object' || raw === null || !('pattern' in raw)) {
      this.logger.warn(`${this.transport.name}: dropped a packet without a pattern`);
      return;
    }
    const packet = raw as { pattern: unknown; data?: unknown; id?: unknown };
    const id = packet.id;
    if (id !== undefined && !validId(id)) {
      this.logger.warn(`${this.transport.name}: dropped a packet with an invalid id`);
      return;
    }
    const route = routeFromWire(packet.pattern);
    // Draining, events are still handled (counted in flight); requests are turned away.
    const open = this.state === 'listening' || (this.state === 'draining' && id === undefined);
    if (!open) {
      // Shutting down: tell a waiting client now rather than let it time out.
      if (id !== undefined)
        this.safeReply(reply, {
          err: { status: 'error', message: SHUTTING_DOWN_MESSAGE },
          isDisposed: true,
          id,
        });
      else
        this.logger.warn(`${this.transport.name}: dropped event "${route}": the server is closed`);
      return;
    }
    const entry = this.handlers.get(route);
    if (id === undefined) {
      // Like Nest, an event with no event handler runs the message handler (ClientProxy.emit()).
      const list = entry?.events.length ? entry.events : entry?.message ? [entry.message] : [];
      if (list.length === 0) return this.logger.error(noEventHandler(route));
      for (const handler of list) this.runEvent(handler, route, packet.data, context);
      return;
    }
    if (!entry?.message) {
      this.safeReply(reply, { id, status: 'error', err: NO_MESSAGE_HANDLER });
      return;
    }
    this.runMessage(entry.message, route, packet.data, id, context, reply);
  }

  private runMessage(
    handler: CompiledHandler,
    route: string,
    data: unknown,
    id: string | number,
    context: (pattern: string) => object,
    reply: ReplyFn,
  ): void {
    const done = this.inflight.start();
    const ctx = this.context(handler, route, data, context, id);
    const send = (outcome: Outcome) => sendReplies(outcome, id, reply, handler.handleError, ctx);
    const out = handler.run(ctx);
    (out instanceof Promise ? out.then(send) : send(out))
      .catch((error: unknown) => this.replyFailed(route, error, reply, id))
      .finally(() => this.finish(ctx, done));
  }

  private runEvent(
    handler: CompiledHandler,
    route: string,
    data: unknown,
    context: (pattern: string) => object,
  ): void {
    const done = this.inflight.start();
    const ctx = this.context(handler, route, data, context, undefined);
    const out = handler.run(ctx);
    const drain = (outcome: Outcome) => drainEvent(outcome, handler.handleError, ctx);
    (out instanceof Promise ? out.then(drain) : drain(out))
      .catch((error: unknown) => this.logger.error(`Event handler for "${route}" failed`, error))
      .finally(() => this.finish(ctx, done));
  }

  private context(
    handler: CompiledHandler,
    route: string,
    data: unknown,
    context: (pattern: string) => object,
    id: string | number | undefined,
  ): RpcContext {
    const ctx = new RpcContext(route, data, context(route), handler.info, id);
    if (handler.scoped) ctx._scope = new RequestScope(ctx);
    return ctx;
  }

  private finish(ctx: RpcContext, done: () => void): void {
    const scope = ctx._scope;
    const ended = scope?.end();
    if (ended) void ended.then(done);
    else done();
  }

  private safeReply(reply: ReplyFn, packet: WritePacket): void {
    try {
      const out = reply(packet);
      if (isThenable(out)) Promise.resolve(out).catch((e: unknown) => this.replyFailed('', e));
    } catch (error) {
      this.replyFailed('', error);
    }
  }

  private replyFailed(route: string, error: unknown, reply?: ReplyFn, id?: string | number): void {
    // The peer went away mid-reply: nothing to answer, and nothing the app did wrong.
    if (error instanceof ReplyClosedError) return;
    this.logger.error(`Could not reply${route ? ` to "${route}"` : ''}`, error);
    // A value JSON can't hold (a BigInt, a cycle): answer, so the client doesn't time out.
    if (error instanceof ReplySerializationError && reply && id !== undefined)
      this.safeReply(reply, {
        err: { status: 'error', message: UNKNOWN_EXCEPTION_MESSAGE },
        isDisposed: true,
        id,
      });
  }

  /**
   * Take no new messages, then wait up to drainTimeout for handlers in flight and their
   * replies. New requests meanwhile get an error reply; nothing is cut off before the wait.
   */
  drain(): Promise<void> {
    if (this.state === 'idle' || this.state === 'closed') return Promise.resolve();
    // Once: beforeApplicationShutdown and close() both drain, and wait for the same drain.
    return (this.draining ??= (async () => {
      if (this.transport.deliversUntilStopped) {
        // Messages routed here before the transport stopped are handled, not refused.
        await this.transport.stopAccepting();
        this.state = 'draining';
      } else {
        this.state = 'draining';
        await this.transport.stopAccepting();
      }
      if (!(await this.inflight.idle(this.drainTimeout)))
        this.logger.warn(
          `${this.transport.name}: ${this.inflight.size} handler(s) still running after ${this.drainTimeout}ms (drainTimeout); closing anyway`,
        );
    })());
  }

  /** drain(), then close every connection. Idempotent. */
  close(): Promise<void> {
    return (this.closing ??= (async () => {
      await this.drain();
      this.state = 'closed';
      await this.transport.close();
    })());
  }

  beforeApplicationShutdown(): Promise<void> {
    return this.drainAfterHttp ? Promise.resolve() : this.drain();
  }

  onApplicationShutdown(): Promise<void> {
    return this.close();
  }
}
