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
