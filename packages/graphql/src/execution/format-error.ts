import { HttpException, ValidationException, type Context } from '@bunavel/http';
import type { ErrorMapper } from '@bunavel/http';
import { GraphQLError, type GraphQLFormattedError } from 'graphql';

const CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'TOO_MANY_REQUESTS',
  500: 'INTERNAL_SERVER_ERROR',
  503: 'SERVICE_UNAVAILABLE',
  504: 'GATEWAY_TIMEOUT',
};

/** `extensions.code` for an HttpException: BAD_USER_INPUT for validation, else from the status. */
export function errorCode(error: HttpException): string {
  if (error instanceof ValidationException) return 'BAD_USER_INPUT';
  const known = CODES[error.status];
  if (known) return known;
  // A custom exception class names its code: PaymentRequiredException → PAYMENT_REQUIRED.
  const name = error.name.replace(/Exception$/, '');
  if (name && name !== 'Http') return name.replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
  return `HTTP_${error.status}`;
}

export interface FormatOptions {
  mask: boolean;
  mappers: readonly ErrorMapper[];
  http: Context;
  /** Reports an error no one meant to send (logged through the app's onUnhandledError). */
  report: (error: unknown) => void;
}

const INTERNAL = 'Internal server error';

/**
 * A field or request error as the client sees it:
 * - errors graphql-js raised itself (syntax, validation, coercion) and GraphQLErrors a
 *   resolver threw: as they are;
 * - HttpExceptions (and errors the app's mappers turn into one): their message, with
 *   `extensions.code` ('FORBIDDEN', 'BAD_USER_INPUT'...), `extensions.status` and the
 *   exception's other body fields (`issues` of a ValidationException);
 * - errors carrying their own `extensions.code`: as they are;
 * - anything else: reported, and masked as 'Internal server error' unless `maskErrors: false`.
 */
export function formatError(error: GraphQLError, options: FormatOptions): GraphQLFormattedError {
  const original = error.originalError;
  if (!original || original instanceof GraphQLError) return error.toJSON();
  let mapped: unknown = original;
  if (!(original instanceof HttpException)) {
    for (const mapper of options.mappers) {
      let out: unknown;
      try {
        out = mapper(original, options.http);
      } catch (mapperError) {
        options.report(mapperError);
        continue;
      }
      if (out instanceof HttpException) {
        mapped = out;
        break;
      }
    }
  }
  if (mapped instanceof HttpException) {
    const extra = typeof mapped.body === 'object' ? { ...mapped.body } : {};
    delete extra.message;
    delete extra.statusCode;
    return withExtensions(error, mapped.message, {
      ...error.extensions,
      ...extra,
      code: errorCode(mapped),
      status: mapped.status,
    });
  }
  if (typeof error.extensions?.code === 'string') return error.toJSON();
  options.report(original);
  return withExtensions(error, options.mask ? INTERNAL : error.message, {
    ...error.extensions,
    code: 'INTERNAL_SERVER_ERROR',
  });
}

function withExtensions(
  error: GraphQLError,
  message: string,
  extensions: Record<string, unknown>,
): GraphQLFormattedError {
  return {
    message,
    ...(error.locations ? { locations: error.locations } : {}),
    ...(error.path ? { path: error.path } : {}),
    extensions,
  };
}
