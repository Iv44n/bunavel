// Shared by every feature server, so payloads, secrets and options are the same everywhere.
export const PORT = Number(process.env.PORT ?? 4000);
export const GROUP = process.env.BENCH_GROUP ?? 'compress';
/** The only origin CORS allows (with credentials). */
export const ORIGIN = 'https://app.example.com';
/** A signing secret long enough for every library (bunavel and @fastify/session want 32+). */
export const SECRET = 'a-bench-secret-of-more-than-32-characters!';
export const UPLOAD_BOUNDARY = 'bunavelbenchboundary7MA4YWxkTrZu0gW';

/** About 10 KB of JSON: 60 catalogue items. */
export const BIG = {
  items: Array.from({ length: 60 }, (_, i) => ({
    id: i,
    sku: `sku-${String(i).padStart(4, '0')}`,
    name: `Catalogue item number ${i}`,
    description: 'A plain description that compresses the way real API text does.',
    price: Math.round(i * 137.5) / 10,
    tags: ['bench', i % 2 ? 'odd' : 'even'],
  })),
};

export const user = (id: string) => ({ id, name: 'Ada' });

/** helmet's default Content-Security-Policy, given to Hono's secureHeaders (which sets none by default). */
export const HELMET_CSP = {
  defaultSrc: ["'self'"],
  baseUri: ["'self'"],
  fontSrc: ["'self'", 'https:', 'data:'],
  formAction: ["'self'"],
  frameAncestors: ["'self'"],
  imgSrc: ["'self'", 'data:'],
  objectSrc: ["'none'"],
  scriptSrc: ["'self'"],
  scriptSrcAttr: ["'none'"],
  styleSrc: ["'self'", 'https:', "'unsafe-inline'"],
  upgradeInsecureRequests: [],
};

/**
 * Spans exported so far, for the `/debug/spans` route the tracing check reads. On globalThis,
 * since Nest's preloaded tracing bundle and its app bundle each have a copy of this module.
 */
const g = globalThis as { __benchSpans?: { spans: number } };

export const exported = (g.__benchSpans ??= { spans: 0 });

/**
 * An OpenTelemetry SDK exporter that only counts, for the servers on the OpenTelemetry SDK
 * (Nest, Hono, Elysia); bunavel's own exporter interface gets the same counting exporter.
 */
export const countingExporter = {
  export(spans: unknown[], done: (result: { code: number }) => void) {
    exported.spans += spans.length;
    done({ code: 0 });
  },
  shutdown: () => Promise.resolve(),
  forceFlush: () => Promise.resolve(),
};

/** A pino destination to /dev/null, buffered and asynchronous (pino's fast production setting). */
export const pinoDevNull = { dest: '/dev/null', minLength: 4096, sync: false };

export const needs = (...groups: string[]) => groups.includes(GROUP);
