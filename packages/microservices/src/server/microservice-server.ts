import type {
  MessageDispatcher,
  ReplyFn,
  ServerTransport,
  SettleFn,
  StreamPeer,
} from '../interfaces/transport.interface';
import {
  CLOSE_STREAMS_TIMEOUT,
  STREAM_CREDIT_TIMEOUT,
  STREAM_HANDSHAKE_TIMEOUT,
  NO_MESSAGE_HANDLER,
  noEventHandler,
  SHUTTING_DOWN_MESSAGE,
} from '../microservices.constants';
import type { CompiledHandler, Outcome } from '../pipeline/pipeline.types';
import { failedLater, NOT_HANDLED, settleAfter, verdictOf, type Verdict } from './dispatch-verdict';
import type { HandlerRegistry } from './handler-registry';
import { finishRun, handlerContext, isStream, linkFlow, runHandler } from './handler-run';
import { InFlight } from './in-flight';
import { resolveRoute, validId } from './resolve-route';
import type { Abandon, ServerLogger } from './server-logger';
import { replyFailed, safeReply } from './reply-safely';
import { runEvent, type EventEnv } from './run-event';
import { sendReplies } from './send-replies';
import { creditOf, isControlPacket, StreamFlows, type StreamFlow } from './stream-flows';
import { withTimeout } from '../utils/with-timeout';

export { ReplyClosedError, ReplySerializationError } from './reply-errors';
export type { ServerLogger } from './server-logger';

/**
 * One microservice server: routes the packets its transport decodes to compiled handlers,
 * writes their replies, and counts them in flight so close() can drain. Joins the app's
 * lifecycle: it drains in beforeApplicationShutdown (connections and the app's providers
 * are still open) and closes its transport in onApplicationShutdown.
 */
export class MicroserviceServer implements MessageDispatcher {
  private readonly inflight = new InFlight();
  /** Streamed replies their clients may stop (cancel, a closed connection) or pace (credit). */
  private readonly flows: StreamFlows;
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
    /** ms a paced stream waits for credit before it is stopped (default 5 minutes). */
    streamCreditTimeout = STREAM_CREDIT_TIMEOUT,
  ) {
    this.abandon = { timeout: drainTimeout, warn: this.warn };
    this.eventEnv = { inflight: this.inflight, logger, warn: this.warn, abandon: this.abandon };
    this.flows = new StreamFlows(
      { credit: streamCreditTimeout, handshake: STREAM_HANDSHAKE_TIMEOUT },
      (message) => this.logger.warn(`${transport.name}: ${message}`),
    );
  }

  /** Streamed replies in flight that can be stopped. */
  get streams(): number {
    return this.flows.size;
  }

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
      if (this.closing === undefined) this.state = 'idle';
      throw error;
    }
    // close() ran while the transport was starting: whatever it opened since is closed too.
    if (this.closing !== undefined) {
      await this.closing;
      await this.transport.close();
      throw new Error(`${this.transport.name} microservice closed while it was starting`);
    }
  }

  extrasOf(route: string): Record<string, unknown> | undefined {
    return this.handlers.extras(route);
  }

  hasMessageHandler(route: string): boolean {
    return this.handlers.get(route)?.message !== undefined;
  }

  dispatch(
    raw: unknown,
    context: (pattern: string) => object,
    reply: ReplyFn,
    settle?: SettleFn,
    signal?: AbortSignal,
    peer?: StreamPeer,
  ): void {
    if (isControlPacket(raw)) {
      if (peer) this.flows.control(peer, raw);
      settle?.(NOT_HANDLED);
      return;
    }
    if (!this.route(raw, context, reply, settle, signal, peer)) settle?.(NOT_HANDLED);
  }

  release(peer: StreamPeer): void {
    this.flows.release(peer);
  }

  /** Runs the packet's handlers; false if none runs (settle is then the caller's). */
  private route(
    raw: unknown,
    context: (pattern: string) => object,
    reply: ReplyFn,
    settle: SettleFn | undefined,
    signal: AbortSignal | undefined,
    peer: StreamPeer | undefined,
  ): boolean {
    if (typeof raw !== 'object' || raw === null || !('pattern' in raw)) {
      this.logger.warn(`${this.transport.name}: dropped a packet without a pattern`);
      return false;
    }
    const packet = raw as { pattern: unknown; data?: unknown; id?: unknown };
    const id = packet.id;
    if (id !== undefined && !validId(id)) {
      this.logger.warn(`${this.transport.name}: dropped a packet with an invalid id`);
      return false;
    }
    const route = resolveRoute(packet.pattern, (r) => this.handlers.get(r) !== undefined);
    // Draining, events are still handled (counted in flight); requests are turned away.
    const open = this.state === 'listening' || (this.state === 'draining' && id === undefined);
    if (!open) {
      // Shutting down: tell a waiting client now rather than let it time out.
      if (id !== undefined)
        safeReply(this.logger, reply, {
          err: { status: 'error', message: SHUTTING_DOWN_MESSAGE },
          isDisposed: true,
          id,
        });
      else
        this.logger.warn(`${this.transport.name}: dropped event "${route}": the server is closed`);
      return false;
    }
    const entry = this.handlers.get(route);
    if (id === undefined) {
      // An event with no event handler runs the message handler (ClientProxy.emit()).
      const list = entry?.events.length ? entry.events : entry?.message ? [entry.message] : [];
      if (list.length === 0) {
        this.logger.error(noEventHandler(route));
        return false;
      }
      const done = settle && settleAfter(list.length, settle);
      for (const handler of list)
        runEvent(this.eventEnv, handler, route, packet.data, context, done);
      return true;
    }
    if (!entry?.message) {
      safeReply(this.logger, reply, { id, status: 'error', err: NO_MESSAGE_HANDLER });
      return false;
    }
    // A call its transport can abort (gRPC) can be stopped too: a peer of its own.
    const stopper = peer ?? (signal && {});
    const stoppable = stopper && { peer: stopper, credit: peer && creditOf(packet) };
    this.runMessage(entry.message, route, packet.data, id, context, reply, {
      settled: settle && settleAfter(1, settle),
      signal,
      flow: stoppable || undefined,
    });
    return true;
  }

  private runMessage(
    handler: CompiledHandler,
    route: string,
    data: unknown,
    id: string | number,
    context: (pattern: string) => object,
    reply: ReplyFn,
    opts: {
      settled?: (verdict: Verdict) => void;
      /** The requester went away (a cancelled call): stop counting the handler in flight. */
      signal?: AbortSignal;
      flow?: { peer: StreamPeer; credit: number | undefined };
    },
  ): void {
    const { settled, signal } = opts;
    let flow: StreamFlow | undefined;
    const done = this.inflight.start();
    // The requester went away: a drain doesn't wait for this handler any more (done() runs
    // once), and its stream stops.
    signal?.addEventListener(
      'abort',
      () => {
        done();
        flow?.stop('gone');
      },
      { once: true },
    );
    const ctx = handlerContext(handler, route, data, context, id, signal);
    let verdict: Verdict = { internalError: false, rejected: false, failed: false };
    const paced = opts.flow;
    const openFlow =
      paced &&
      (() => linkFlow((flow = this.flows.open(paced.peer, id, paced.credit)), ctx, signal));
    const send = (outcome: Outcome) => {
      verdict = verdictOf(outcome);
      // The requester went away (a cancelled call): nobody reads a reply.
      if (signal?.aborted && !isStream(outcome)) return Promise.resolve(false);
      return sendReplies(
        outcome,
        id,
        reply,
        handler.handleError,
        ctx,
        failedLater(verdict),
        openFlow || undefined,
        this.warn,
      );
    };
    const out = runHandler(handler, ctx);
    (out instanceof Promise ? out.then(send) : send(out))
      // A streamed reply that failed midway with an internal error.
      .then((internal) => void (verdict.internalError ||= internal))
      .catch((error: unknown) => replyFailed(this.logger, route, error, reply, id))
      .finally(() => {
        if (flow && paced) this.flows.close(paced.peer, id, flow);
        finishRun(ctx, done, settled && (() => settled(verdict)), this.abandon);
      });
  }

  private readonly warn = (message: string): void =>
    this.logger.warn(`${this.transport.name}: ${message}`);
  /** Work an abort left running holds a message's scope and in-flight slot for drainTimeout. */
  private readonly abandon: Abandon;
  private readonly eventEnv: EventEnv;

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
      // Streams still running stop: their clients are told, their sources' finally blocks run.
      await withTimeout(this.flows.closeAll(), CLOSE_STREAMS_TIMEOUT, undefined);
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
