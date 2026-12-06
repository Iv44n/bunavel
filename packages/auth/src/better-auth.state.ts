import type { RequestContext } from '@bunavel/http';

/**
 * Users produced by betterAuth() for one request, linked to that request so a
 * policy holding only the user can still check permissions with its session.
 * The user object is a fresh copy per request, so the link can't cross requests.
 */
export const requestOfUser = new WeakMap<object, RequestContext>();
