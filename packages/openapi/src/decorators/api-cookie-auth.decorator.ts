import { ApiSecurity } from './api-security.decorator';

/** Require a cookie scheme (define it in `securitySchemes`, with the cookie's name). */
export const ApiCookieAuth = (name = 'cookie') => ApiSecurity(name);
