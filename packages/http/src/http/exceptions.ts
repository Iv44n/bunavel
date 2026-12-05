export interface HttpExceptionOptions {
  /** Extra response headers, e.g. `Retry-After` or `WWW-Authenticate`. */
  headers?: ResponseInit['headers'];
  /** The underlying error (kept for logging; never sent to the client). */
  cause?: unknown;
}

export class HttpException extends Error {
  readonly headers: ResponseInit['headers'] | undefined;

  constructor(
    readonly status: number,
    readonly body: string | Record<string, unknown>,
    options?: HttpExceptionOptions,
  ) {
    super(
      typeof body === 'string' ? body : String(body.message ?? `HTTP ${status}`),
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = new.target.name;
    this.headers = options?.headers;
  }

  toResponse(): Response {
    const payload =
      typeof this.body === 'string'
        ? { statusCode: this.status, message: this.body }
        : { statusCode: this.status, ...this.body };
    return Response.json(payload, { status: this.status, headers: this.headers });
  }
}

const make = (status: number, fallback: string) =>
  class extends HttpException {
    constructor(body: string | Record<string, unknown> = fallback, options?: HttpExceptionOptions) {
      super(status, body, options);
    }
  };

export class BadRequestException extends make(400, 'Bad Request') {}
export class UnauthorizedException extends make(401, 'Unauthorized') {}
export class ForbiddenException extends make(403, 'Forbidden') {}
export class NotFoundException extends make(404, 'Not Found') {}
export class ConflictException extends make(409, 'Conflict') {}
export class PayloadTooLargeException extends make(413, 'Payload Too Large') {}
export class UnsupportedMediaTypeException extends make(415, 'Unsupported Media Type') {}
export class UnprocessableEntityException extends make(422, 'Unprocessable Entity') {}
export class TooManyRequestsException extends make(429, 'Too Many Requests') {}
export class InternalServerErrorException extends make(500, 'Internal Server Error') {}
export class ServiceUnavailableException extends make(503, 'Service Unavailable') {}
export class GatewayTimeoutException extends make(504, 'Gateway Timeout') {}

export type ValidationIssue = {
  in: 'body' | 'query' | 'params' | 'headers' | 'files';
  path: string;
  message: string;
};

export class ValidationException extends BadRequestException {
  constructor(readonly issues: ValidationIssue[]) {
    super({ message: 'Validation failed', issues });
  }
}
