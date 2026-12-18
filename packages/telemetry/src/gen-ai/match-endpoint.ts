import type { Instrumentation } from '@bunavel/core/internal';
import type {
  ResolvedGenAi,
  ResolvedGenAiEndpoint,
} from '../interfaces/resolved-telemetry-options.interface';

/** An app's GenAI options, and whether its metrics record fetch() calls. */
export interface GenAiRegistration {
  genAi: ResolvedGenAi;
  metrics: boolean;
}

/** Each app's registration, by its instrumentation: what trace.fetch() reads. */
const byInstrumentation = new WeakMap<Instrumentation, GenAiRegistration>();

/** @internal */
export function registerGenAi(
  instrumentation: Instrumentation,
  registration: GenAiRegistration,
): () => void {
  byInstrumentation.set(instrumentation, registration);

  return () => {
    if (byInstrumentation.get(instrumentation) === registration)
      byInstrumentation.delete(instrumentation);
  };
}

/** @internal The app's registration, if recognition is on. */
export function genAiFor(instrumentation: Instrumentation): GenAiRegistration | undefined {
  return byInstrumentation.get(instrumentation);
}

/** Endpoints whose check threw, warned about once each. */
const warned = new WeakSet<ResolvedGenAiEndpoint>();

function warnOnce(endpoint: ResolvedGenAiEndpoint, error: unknown): void {
  if (warned.has(endpoint)) return;

  warned.add(endpoint);
  console.warn(
    `[bunavel:telemetry] the genAi endpoint for '${endpoint.provider}' threw while matching a URL (skipped):`,
    error instanceof Error ? error.message : error,
  );
}

function pathMatches(path: RegExp | string, pathname: string): boolean {
  // RegExps are compiled without `g`/`y` at resolve time: test() keeps no position.
  return typeof path === 'string' ? pathname.endsWith(path) : path.test(pathname);
}

/**
 * The first endpoint the URL is: host, then path, then the endpoint's own check; one matched
 * by path alone also needs `bodyFits` (the request body looks like its API's).
 */
export function matchEndpoint(
  endpoints: readonly ResolvedGenAiEndpoint[],
  url: URL,
  bodyFits: (endpoint: ResolvedGenAiEndpoint) => boolean = () => false,
): ResolvedGenAiEndpoint | undefined {
  const hostname = url.hostname.toLowerCase();
  const pathname = url.pathname;

  for (const e of endpoints) {
    // Each endpoint on its own: one whose check throws is skipped, the others still match.
    try {
      if (e.host && !e.host(hostname)) continue;

      if (!pathMatches(e.path, pathname)) continue;

      if (e.match && !e.match(url)) continue;

      if (e.byPath && !bodyFits(e)) continue;
    } catch (error) {
      warnOnce(e, error);
      continue;
    }

    return e;
  }

  return undefined;
}
