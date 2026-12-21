import type { HeadersInput, HeadersRecord } from '../client.types';

export interface ClientOptions {
  /**
   * Sends each request. Defaults to the global fetch; `(request) => app.handle(request)` calls
   * an app in process, as tests do.
   */
  fetch?: (request: Request) => Promise<Response>;
  /** Sent with every request; a call's own headers win. */
  headers?: HeadersInput | HeadersRecord;
}
