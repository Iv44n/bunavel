import { TooManyRequestsException } from '@bunavel/http';

/** The 429 ThrottlerGuard throws: carries Retry-After and RateLimit-* headers. */
export class ThrottlerException extends TooManyRequestsException {}
