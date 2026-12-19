import { RpcException } from '../../exceptions/rpc.exception';

const UNKNOWN = 2;
/**
 * The gRPC code for an HttpException's status (what an auth guard's 401 or 403, or a service
 * shared with HTTP routes, replies with): google.rpc.Code's mapping to HTTP, read backwards.
 */
const FROM_HTTP: ReadonlyMap<number, number> = new Map([
  [400, 3], // INVALID_ARGUMENT
  [401, 16], // UNAUTHENTICATED
  [403, 7], // PERMISSION_DENIED
  [404, 5], // NOT_FOUND
  [408, 4], // DEADLINE_EXCEEDED
  [409, 6], // ALREADY_EXISTS
  [422, 3], // INVALID_ARGUMENT
  [429, 8], // RESOURCE_EXHAUSTED
  [499, 1], // CANCELLED
  [500, 13], // INTERNAL
  [501, 12], // UNIMPLEMENTED
  [503, 14], // UNAVAILABLE
  [504, 4], // DEADLINE_EXCEEDED
]);
// Half of a surrogate pair without the other half: grpc-js can't encode it in a trailer.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

const wellFormed = (text: string) => text.replace(LONE_SURROGATE, '\ufffd');

const isMetadata = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { getMap?: unknown }).getMap === 'function';

/**
 * A reply's `err` (an RpcException's `{ code, message }`) as the status grpc-js sends: its
 * integer `code` (else, for an HttpException's `statusCode`, the matching gRPC code, else
 * UNKNOWN), its `details` or `message` as the status message, and its `metadata` (grpc-js'
 * `Metadata`) as trailers.
 */
export function toGrpcStatus(err: unknown): {
  code: number;
  details: string;
  metadata?: unknown;
} {
  if (typeof err !== 'object' || err === null)
    return { code: UNKNOWN, details: wellFormed(String(err)) };

  const e = err as {
    code?: unknown;
    statusCode?: unknown;
    details?: unknown;
    message?: unknown;
    metadata?: unknown;
  };
  const fromHttp = typeof e.statusCode === 'number' ? FROM_HTTP.get(e.statusCode) : undefined;
  const code = Number.isInteger(e.code) ? (e.code as number) : (fromHttp ?? UNKNOWN);
  let details: string;

  if (typeof e.details === 'string') details = e.details;
  else if (typeof e.message === 'string') details = e.message;
  else details = e.message === undefined ? 'Unknown Error' : safeString(e.message);

  const status: { code: number; details: string; metadata?: unknown } = {
    code,
    details: wellFormed(details),
  };

  if (isMetadata(e.metadata)) status.metadata = e.metadata;

  return status;
}

function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return 'Unknown Error';
  }
}

/**
 * A grpc-js ServiceError as the RpcException a client rejects with: `{ code, message }`,
 * and the trailers as its (non-enumerable) `metadata`.
 */
export function fromServiceError(error: unknown): RpcException {
  const e = error as { code?: unknown; details?: unknown; message?: unknown; metadata?: unknown };
  const out: { code: number; message: string; metadata?: unknown } = {
    code: typeof e.code === 'number' ? e.code : UNKNOWN,
    message: typeof e.details === 'string' ? e.details : String(e.message ?? 'Unknown Error'),
  };

  // Not enumerable: the trailers (grpc-js' Metadata) don't belong in a comparison or a log.
  if (isMetadata(e.metadata))
    Object.defineProperty(out, 'metadata', { value: e.metadata, enumerable: false });

  return new RpcException(out);
}
