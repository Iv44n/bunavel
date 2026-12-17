import { HttpException, ValidationException, type Context } from '@bunavel/http';
import type { ErrorMapper } from '@bunavel/http';
import type { GraphQLFormattedError } from 'graphql';
import { GraphQLError } from '../utils/peers';
import { withoutEchoedValue } from '../utils/graphql-compat';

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

  // graphql-js' own request errors point into the document; bunavel's (a `context` option
  // or a stream that threw, see toGraphQLError) don't, and are handled as a field's.
  if (!error.path && error.locations) return formatRequestError(error, options);

  if (!original || original instanceof GraphQLError) return error.toJSON();

  const mapped = toHttpException(original, options);

  if (mapped) return withHttpException(error, mapped);

  if (typeof error.extensions?.code === 'string') return error.toJSON();

  options.report(original);

  return withExtensions(error, options.mask ? INTERNAL : error.message, {
    ...error.extensions,
    code: 'INTERNAL_SERVER_ERROR',
  });
}

/**
 * A request error (no path: a variable that doesn't fit, a literal a scalar refused): what a
 * scalar's coercion threw is wrapped one or two levels down. An HttpException there (or an
 * error the app's mappers turn into one) answers as on a field; anything else is bad input,
 * sent with graphql-js' message (the value it quotes removed), neither reported nor masked.
 */
function formatRequestError(error: GraphQLError, options: FormatOptions): GraphQLFormattedError {
  for (let cause = error.originalError; cause;) {
    if (!(cause instanceof GraphQLError)) {
      const mapped = toHttpException(cause, options);

      if (mapped) return withHttpException(error, mapped);

      break;
    }

    cause = cause.originalError;
  }

  const message = withoutEchoedValue(error.message, error.originalError?.message);

  return message === undefined ? error.toJSON() : { ...error.toJSON(), message };
}

/** The HttpException `error` is, or the first one the app's mappers turn it into. */
function toHttpException(error: Error, options: FormatOptions): HttpException | undefined {
  if (error instanceof HttpException) return error;

  for (const mapper of options.mappers) {
    let out: unknown;

    try {
      out = mapper(error, options.http);
    } catch (mapperError) {
      options.report(mapperError);
      continue;
    }

    if (out instanceof HttpException) return out;
  }

  return undefined;
}

function withHttpException(error: GraphQLError, mapped: HttpException): GraphQLFormattedError {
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
