import type { StandardSchemaV1 } from '@bunavel/core';
import type { Transport } from '../microservices.constants';

/** Options of `@MessagePattern()` and `@EventPattern()`. */
export interface PatternOptions {
  /** Validate (and parse) the payload with a Standard Schema (zod, valibot...) before the handler runs. */
  schema?: StandardSchemaV1;
  /** Only on servers of this transport. Default: every server. */
  transport?: Transport;
  /**
   * Options of the handler for its transport: the MQTT transport subscribes to the pattern
   * with `{ qos }` (over the server's `subscribeOptions`).
   */
  extras?: Record<string, unknown>;
}

/** One decorated handler method. */
export interface PatternHandlerDef {
  key: string | symbol;
  /** The pattern's route string. */
  route: string;
  kind: 'message' | 'event';
  schema: StandardSchemaV1 | undefined;
  transport: Transport | undefined;
  /** The class whose decorator declared it (an override decorated again replaces it). */
  owner: object;
  /** The route, when it depends on the class it is declared on (`@GrpcMethod()` names its service after it). */
  routeFor?: (cls: Function) => string;
  extras?: Record<string, unknown>;
}
