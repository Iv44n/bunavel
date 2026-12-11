import { RpcException } from '../../exceptions/rpc.exception';

const UNKNOWN = 2;
// Half of a surrogate pair without the other half: grpc-js can't encode it in a trailer.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

const wellFormed = (text: string) => text.replace(LONE_SURROGATE, '\ufffd');

const isMetadata = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { getMap?: unknown }).getMap === 'function';

/**
 * A reply's `err` (an RpcException's `{ code, message }`) as the status grpc-js sends: its
 * integer `code` (else UNKNOWN), its `details` or `message` as the status message, and its
 * `metadata` (grpc-js' `Metadata`) as trailers.
 */
export function toGrpcStatus(err: unknown): {
  code: number;
  details: string;
  metadata?: unknown;
} {
  if (typeof err !== 'object' || err === null)
    return { code: UNKNOWN, details: wellFormed(String(err)) };

  const e = err as { code?: unknown; details?: unknown; message?: unknown; metadata?: unknown };
  const code = Number.isInteger(e.code) ? (e.code as number) : UNKNOWN;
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
