/** A `wire` or `codec` option that can't work, refused when the server or client is built. */
export class WireOptionsError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'WireOptionsError';
  }
}
