export const OPENAPI = Symbol.for('bunavel:openapi');

export const OPENAPI_VERSION = '3.1.0';
/** @Public() from bunavel/auth (read by key, so this package doesn't depend on it). */
export const IS_PUBLIC = Symbol.for('bunavel:auth:public');
export const IGNORED_HEADERS = new Set(['accept', 'content-type', 'authorization']);

export const COMPONENT_NAME = /^[\w.-]+$/;
/** '#/$defs/Name' or '#/definitions/Name', optionally followed by a pointer into it. */
export const LOCAL_DEF = /^#\/(?:\$defs|definitions)\/([^/]+)(.*)$/;
/** The converted schema's own root, as a def, when it has to be hoisted (can't clash: has NUL). */
export const ROOT = '\u0000root';

// Major versions pinned, so a breaking UI release can't change the page; scriptUrl overrides.
export const SCALAR = 'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1';
export const SWAGGER_UI = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5';
