export class HttpException extends Error {
  constructor(
    readonly status: number,
    readonly body: string | Record<string, unknown>,
  ) {
    super(typeof body === 'string' ? body : String(body.message ?? `HTTP ${status}`));
    this.name = new.target.name;
  }

  toResponse(): Response {
    const payload =
      typeof this.body === 'string'
        ? { statusCode: this.status, message: this.body }
        : { statusCode: this.status, ...this.body };
    return Response.json(payload, { status: this.status });
  }
}

const make = (status: number, fallback: string) =>
  class extends HttpException {
    constructor(body: string | Record<string, unknown> = fallback) {
      super(status, body);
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
export class InternalServerErrorException extends make(500, 'Internal Server Error') {}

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
