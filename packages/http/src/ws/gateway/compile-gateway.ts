import { handlerMarksWanted, markHandler } from '@bunavel/core/internal';
import type { WsClient } from '../client';
import type {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayDrain,
} from '../interfaces/gateway-hooks.interface';
import type { GatewayOptions, MessageDef } from '../interfaces/gateway-options.interface';
import type { CompiledMessage, WsStep } from '../pipeline/pipeline.types';
import type { CompiledGateway } from './gateway.types';

/** Bun's default per-message limit. */
export const DEFAULT_MAX_PAYLOAD = 16 * 1024 * 1024;

function hasMethod<K extends string>(
  obj: object,
  key: K,
): obj is Record<K, (...args: never[]) => unknown> {
  return typeof (obj as Record<string, unknown>)[key] === 'function';
}

/**
 * `target` is the gateway instance, or for a request-scoped gateway a function returning
 * the connection's instance (then methods are looked up on the class prototype).
 * `compile` builds each handler's pipeline around the step that calls its method.
 */
export function compileGateway(
  cls: Function,
  path: string,
  target: object | ((client: WsClient) => object),
  messages: MessageDef[],
  compile: (message: MessageDef, step: WsStep) => CompiledMessage,
  options: GatewayOptions = {},
): CompiledGateway {
  const handlers: CompiledGateway['handlers'] = new Map();
  const build = typeof target === 'function' ? target : undefined;
  // One instance per connection, built at open() and kept on the socket.
  const perConnection = build
    ? (client: WsClient) => (client.socket.data.instance ??= build(client))
    : undefined;
  const shape = (perConnection ? cls.prototype : target) as Record<string | symbol, unknown>;

  for (const m of messages) {
    const fn = shape[m.key];

    if (typeof fn !== 'function') throw new Error(`${cls.name}.${String(m.key)} is not a method`);

    if (handlers.has(m.event))
      throw new Error(`Duplicate @SubscribeMessage('${m.event}') in ${cls.name}`);

    const key = m.key;
    // Once a resilient method exists, the handler call is marked (see markHandler).
    const marked = handlerMarksWanted();
    let step: WsStep;

    if (perConnection) {
      step = (ctx) => {
        const instance = perConnection(ctx.client) as Record<string | symbol, WsStep>;

        if (marked) markHandler(ctx, instance, key);

        return instance[key]!(ctx);
      };
    } else if (marked) {
      step = (ctx) => {
        markHandler(ctx, target, key);

        return (fn as WsStep).call(target, ctx);
      };
    } else step = fn.bind(target) as WsStep;

    handlers.set(m.event, compile(m, step));
  }

  const maxPayloadLength = options.maxPayloadLength ?? DEFAULT_MAX_PAYLOAD;
  const common = {
    name: cls.name,
    path,
    heartbeat: options.heartbeat || undefined,
    idleTimeout: options.idleTimeout,
    maxPayloadLength,
    handlers,
  };
  const shared = {
    backpressureLimit: options.backpressureLimit,
    closeOnBackpressureLimit: options.closeOnBackpressureLimit,
    perMessageDeflate: options.perMessageDeflate,
  };

  if (perConnection) {
    // Hooks are checked on each connection's instance (they may be arrow-function fields).
    return {
      ...common,
      shared,
      prepare: perConnection,
      onConnect: (c) => {
        const instance = perConnection(c);

        if (hasMethod(instance, 'handleConnection'))
          return (instance as OnGatewayConnection).handleConnection(c);

        return undefined;
      },
      onDisconnect: (c, code, reason) => {
        const instance = perConnection(c);

        if (hasMethod(instance, 'handleDisconnect'))
          return (instance as OnGatewayDisconnect).handleDisconnect(c, code, reason);

        return undefined;
      },
      onDrain: (c) => {
        const instance = perConnection(c);

        if (hasMethod(instance, 'handleDrain')) return (instance as OnGatewayDrain).handleDrain(c);

        return undefined;
      },
    };
  }

  return {
    ...common,
    prepare: undefined,
    onConnect: hasMethod(shape, 'handleConnection')
      ? (c) => (target as OnGatewayConnection).handleConnection(c)
      : undefined,
    onDisconnect: hasMethod(shape, 'handleDisconnect')
      ? (c, code, reason) => (target as OnGatewayDisconnect).handleDisconnect(c, code, reason)
      : undefined,
    onDrain: hasMethod(shape, 'handleDrain')
      ? (c) => (target as OnGatewayDrain).handleDrain(c)
      : undefined,
    shared,
  };
}
