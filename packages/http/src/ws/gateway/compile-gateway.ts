import type { WsClient } from '../client';
import type {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayDrain,
} from '../interfaces/gateway-hooks.interface';
import type { GatewayOptions, MessageDef } from '../interfaces/gateway-options.interface';
import type { CompiledGateway, MessageHandler } from './gateway.types';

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
 */
export function compileGateway(
  cls: Function,
  target: object | ((client: WsClient) => object),
  messages: MessageDef[],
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
    handlers.set(m.event, {
      fn: perConnection
        ? (ctx) => (perConnection(ctx.client) as Record<string | symbol, MessageHandler>)[key]!(ctx)
        : (fn.bind(target) as MessageHandler),
      schema: m.schema,
    });
  }
  const maxPayloadLength = options.maxPayloadLength ?? DEFAULT_MAX_PAYLOAD;
  const shared = {
    backpressureLimit: options.backpressureLimit,
    closeOnBackpressureLimit: options.closeOnBackpressureLimit,
    perMessageDeflate: options.perMessageDeflate,
  };
  if (perConnection) {
    // Hooks are checked on each connection's instance (they may be arrow-function fields).
    return {
      name: cls.name,
      maxPayloadLength,
      handlers,
      shared,
      prepare: perConnection,
      onConnect: (c) => {
        const instance = perConnection(c);
        if (hasMethod(instance, 'handleConnection'))
          return (instance as OnGatewayConnection).handleConnection(c);
      },
      onDisconnect: (c, code, reason) => {
        const instance = perConnection(c);
        if (hasMethod(instance, 'handleDisconnect'))
          return (instance as OnGatewayDisconnect).handleDisconnect(c, code, reason);
      },
      onDrain: (c) => {
        const instance = perConnection(c);
        if (hasMethod(instance, 'handleDrain')) return (instance as OnGatewayDrain).handleDrain(c);
      },
    };
  }
  return {
    name: cls.name,
    maxPayloadLength,
    handlers,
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
