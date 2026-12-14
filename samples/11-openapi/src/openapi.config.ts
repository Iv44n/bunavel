import type { OpenApiDocumentOptions } from 'bunavel/openapi';

// Document options shared by the served document (main.ts) and the exported file (generate-openapi.ts).
export const openApiOptions = {
  info: { title: 'Cats', version: '1.0.0', description: 'The cats API' },
  tags: [{ name: 'Cats', description: 'Everything about cats' }],
  securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
  // The requirement for every guarded route; open routes get none.
  security: [{ bearer: [] }],
} satisfies OpenApiDocumentOptions;
