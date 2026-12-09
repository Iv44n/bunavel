/** The built-in web middleware behind app.useCompression(), enableCors() and the rest. */
export { compression } from '../http/compression/compression.middleware';
export type { CompressionOptions } from '../http/compression/interfaces/compression-options.interface';
export { cors } from '../http/cors/cors.middleware';
export type { CorsOptions } from '../http/cors/interfaces/cors-options.interface';
export { securityHeaders } from '../http/security-headers/security-headers.middleware';
export type { SecurityHeadersOptions } from '../http/security-headers/interfaces/security-headers-options.interface';
export { csrf } from '../http/csrf/csrf.middleware';
export type { CsrfOptions } from '../http/csrf/interfaces/csrf-options.interface';
export { signedCookiesMiddleware } from '../http/cookies/signed-cookies.middleware';
export type { SignedCookies } from '../http/cookies/signed-cookies';
export type { SignedCookiesOptions } from '../http/cookies/interfaces/signed-cookies-options.interface';
