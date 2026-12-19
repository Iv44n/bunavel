import type { HttpTransport } from '../http-client.types';

/** The default transport: the global fetch, looked up on every request, so a replaced one (a test's, a tracer's) is used. */
export const fetchTransport: HttpTransport = (url, init) => fetch(url, init);
