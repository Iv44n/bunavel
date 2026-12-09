/** Route metadata set by @SkipCsrf(). */
export const SKIP_CSRF = Symbol.for('bunavel:skip-csrf');

/** Methods that must not change state, so they're never checked. */
export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
