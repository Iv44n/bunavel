import { HttpException, type HttpExceptionOptions } from './http.exception';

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
export class MethodNotAllowedException extends make(405, 'Method Not Allowed') {}
export class ConflictException extends make(409, 'Conflict') {}
export class GoneException extends make(410, 'Gone') {}
export class PayloadTooLargeException extends make(413, 'Payload Too Large') {}
export class UnsupportedMediaTypeException extends make(415, 'Unsupported Media Type') {}
export class UnprocessableEntityException extends make(422, 'Unprocessable Entity') {}
export class TooManyRequestsException extends make(429, 'Too Many Requests') {}
export class InternalServerErrorException extends make(500, 'Internal Server Error') {}
export class BadGatewayException extends make(502, 'Bad Gateway') {}
export class ServiceUnavailableException extends make(503, 'Service Unavailable') {}
export class GatewayTimeoutException extends make(504, 'Gateway Timeout') {}
