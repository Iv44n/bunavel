/** Narrow getSession({ returnHeaders: true }) → { headers, response: { user, session } | null }. */
export function asSessionResult(value: unknown): {
  headers: Headers | null;
  response: { user: unknown; session: unknown } | null;
} {
  if (typeof value !== 'object' || value === null || !('response' in value))
    throw new Error('Unexpected Better Auth getSession() result');

  const headers = 'headers' in value && value.headers instanceof Headers ? value.headers : null;
  const response = value.response;

  if (
    typeof response === 'object' &&
    response !== null &&
    'user' in response &&
    'session' in response
  )
    return { headers, response };

  return { headers, response: null };
}
