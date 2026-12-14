import type { Application } from 'bunavel';

export const VERSIONING_TYPES = ['uri', 'header', 'media-type', 'custom'] as const;

export type VersioningType = (typeof VERSIONING_TYPES)[number];

/** Reads a versioning type from text (an env var), refusing anything unknown. */
export function parseVersioningType(value: string): VersioningType {
  const type = VERSIONING_TYPES.find((candidate) => candidate === value);

  if (!type) {
    throw new Error(`Unknown VERSIONING "${value}": use one of ${VERSIONING_TYPES.join(', ')}`);
  }

  return type;
}

/** One app, four ways for a request to name its version. Shared by main.ts and the tests. */
export function setupApp<T extends Application>(app: T, type: VersioningType = 'uri'): T {
  switch (type) {
    case 'uri':
      // GET /v2/cats
      app.enableVersioning({ type: 'uri' });
      break;
    case 'header':
      // GET /cats with X-API-Version: 2; no header means version 1.
      app.enableVersioning({ type: 'header', header: 'X-API-Version', defaultVersion: '1' });
      break;
    case 'media-type':
      // GET /cats with Accept: application/json;v=2
      app.enableVersioning({ type: 'media-type', key: 'v=', defaultVersion: '1' });
      break;
    case 'custom':
      // X-API-Version: v3, 2 → try 3, then 2. Accepts a list and a leading `v`.
      app.enableVersioning({
        type: 'custom',
        defaultVersion: '1',
        extractor: (req) =>
          req.headers
            .get('x-api-version')
            ?.split(',')
            .map((version) => version.trim().replace(/^v/, '')),
      });
      break;
  }

  return app;
}
