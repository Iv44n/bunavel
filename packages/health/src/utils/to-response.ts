import type { HealthCheckResult } from '../interfaces/health-check-result.interface';

/** A HealthCheckResult as a Response: 200 for `ok`, 503 for `error` and `shutting_down`. */
export function toResponse(result: HealthCheckResult, head = false): Response {
  const status = result.status === 'ok' ? 200 : 503;
  const headers = { 'cache-control': 'no-store' };

  if (head)
    return new Response(null, {
      status,
      headers: { ...headers, 'content-type': 'application/json' },
    });

  return Response.json(result, { status, headers });
}

/** @internal The endpoints' answer to anything but GET and HEAD. */
export function methodNotAllowed(): Response {
  return Response.json(
    { statusCode: 405, message: 'Method Not Allowed' },
    { status: 405, headers: { allow: 'GET, HEAD' } },
  );
}
