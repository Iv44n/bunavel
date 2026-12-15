// The stylesheet is loaded as text so its bytes (a U+2212 minus included) reach the page unchanged.
import css from './error-page.css' with { type: 'text' };

/** Reason phrases the error responses use, in JSON bodies and HTML titles. */
const REASONS: Record<number, string> = {
  400: 'Bad Request',
  404: 'Not Found',
  405: 'Method Not Allowed',
  413: 'Content Too Large',
  419: 'Page Expired',
  422: 'Unprocessable Content',
  500: 'Server Error',
  503: 'Service Unavailable',
};

export function reasonPhrase(status: number): string {
  return REASONS[status] ?? 'Error';
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#039;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

/** The production error page: status and message, no debug details. */
export function errorPage(status: number, message: string): string {
  const reason = escapeHtml(reasonPhrase(status));

  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${status} ${reason}</title><style>body{margin:0}${css}</style></head>` +
    `<body><div class="laravel-error"><div class="center"><strong>${status}</strong>` +
    `<span>${escapeHtml(message)}</span></div></div></body></html>`
  );
}

/**
 * Whether the client gets JSON: always on API routes; elsewhere when the preferred `Accept`
 * type is JSON, or for an XMLHttpRequest that prefers no type in particular.
 */
export function expectsJson(req: Request, api: boolean): boolean {
  if (api) return true;

  const preferred = preferredType(req.headers.get('accept'));

  if (preferred !== undefined && (preferred.includes('/json') || preferred.includes('+json')))
    return true;

  const ajax =
    req.headers.get('x-requested-with') === 'XMLHttpRequest' && !req.headers.has('x-inertia');

  return ajax && (preferred === undefined || preferred === '*/*' || preferred === '*');
}

/** The first media type with the highest quality in an `Accept` header. */
function preferredType(accept: string | null): string | undefined {
  if (!accept) return undefined;

  let preferred: string | undefined;
  let best = 0;

  for (const entry of accept.split(',')) {
    const [kind = '', ...params] = entry.toLowerCase().split(';');
    let quality = 1;

    for (const param of params) {
      const [name, value] = param.trim().split('=');

      if (name === 'q' && value?.trim()) {
        const q = Number(value);

        if (!Number.isNaN(q)) {
          quality = q;
          break;
        }
      }
    }

    if (kind.trim() && quality > best) {
      preferred = kind.trim();
      best = quality;
    }
  }

  return preferred;
}

/** An error response, JSON or HTML as the client expects. */
export function errorResponse(
  req: Request,
  api: boolean,
  status: number,
  message: string,
  headers?: ResponseInit['headers'],
): Response {
  const json = expectsJson(req, api);
  const res = json
    ? new Response(JSON.stringify({ message }), { status, headers })
    : new Response(errorPage(status, message), { status, headers });

  res.headers.set('content-type', json ? 'application/json' : 'text/html; charset=utf-8');

  return res;
}
