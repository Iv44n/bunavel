import type { Codec } from './codec.interface';

/**
 * What a transport puts on the wire. `'native'`: bunavel's own format. `'nest'`: the format of
 * `@nestjs/microservices`, to talk to services built with it.
 */
export type Wire = 'native' | 'nest';

/**
 * Options of the transports with a wire format of their own: TCP, Redis, NATS, RMQ, Kafka,
 * MQTT. `C` narrows the codecs a transport takes (Redis: text codecs).
 */
export interface WireOptions<C extends Codec = Codec> {
  /**
   * The wire format: `'native'` (the default) or `'nest'` (`@nestjs/microservices`, to talk to services built with it).
   * Both ends of a connection must agree.
   */
  wire?: Wire;
  /**
   * How messages are encoded, with `wire: 'native'` only. Default `jsonCodec`. Redis carries
   * text, so it refuses a binary codec.
   */
  codec?: C;
}

/** gRPC, in-process and custom transports have no wire format to choose. */
export interface NoWireOptions {
  wire?: never;
  codec?: never;
}
