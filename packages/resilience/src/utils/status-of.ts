/**
 * HTTP status carried by an error (`status` or `statusCode`, as HttpException and most HTTP
 * clients set), if any.
 */
export function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;

  const e = error as { status?: unknown; statusCode?: unknown };
  const s = typeof e.status === 'number' ? e.status : e.statusCode;

  return typeof s === 'number' && Number.isInteger(s) ? s : undefined;
}
