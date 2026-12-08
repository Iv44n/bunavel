import type { ClientCommonOptions } from './client-options.interface';
import type { MicroserviceCommonOptions } from './microservice-options.interface';
import type { NoWireOptions } from './wire-options.interface';

/** Options of the in-process transport, on the server and the client alike. */
export interface InProcessTransportOptions {
  /**
   * The bus: a client reaches the server listening under the same name in this process.
   * Default `'default'`. Give each app its own when several run at once (parallel tests).
   */
  name?: string;
  /**
   * Largest packet, in characters of its JSON, as TCP's `maxBufferSize` (default 16Mi). A
   * bigger request closes the connection on the server; a bigger reply on the client. So
   * what would fail over TCP fails here too.
   */
  maxBufferSize?: number;
}

export interface InProcessMicroserviceOptions extends MicroserviceCommonOptions, NoWireOptions {
  transport: 'IN_PROCESS';
  options?: InProcessTransportOptions;
}

export interface InProcessClientOptions extends ClientCommonOptions, NoWireOptions {
  transport: 'IN_PROCESS';
  options?: InProcessTransportOptions;
}
