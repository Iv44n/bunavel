const STATUS_CODES: Record<string, number> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
};

export function hasStatus(error: unknown, status: string): boolean {
  if (typeof error !== 'object' || error === null) return false;

  if ('status' in error && (error.status === status || error.status === STATUS_CODES[status]))
    return true;

  return 'statusCode' in error && error.statusCode === STATUS_CODES[status];
}
