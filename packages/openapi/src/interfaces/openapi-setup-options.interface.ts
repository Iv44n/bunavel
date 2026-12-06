import type { OpenApiDocumentOptions } from './openapi-document-options.interface';
import type { OpenApiDocument } from './open-api-spec.interface';

export interface DocsUiOptions {
  /** Default '/docs'. */
  path?: string;
  /** Default 'scalar'. Both load from a CDN in the visitor's browser; nothing is installed. */
  ui?: 'scalar' | 'swagger-ui';
  /** The page title. Default: the document's info.title. */
  title?: string;
  /** Override the UI's script (to pin a version or self-host it). */
  scriptUrl?: string;
  /** Override Swagger UI's stylesheet. */
  cssUrl?: string;
  /** The document's URL as the browser should fetch it. Default: `path` (behind a proxy that adds a prefix, set this). */
  specUrl?: string;
}

export interface OpenApiSetupOptions extends OpenApiDocumentOptions {
  /** Where the JSON document is served. Default '/openapi.json'. */
  path?: string;
  /** The docs page. Default `{ path: '/docs', ui: 'scalar' }`; false serves only the JSON. */
  docs?: DocsUiOptions | false;
  /** Adjust the generated document before it's served (runs once, on the first request). */
  transform?: (document: OpenApiDocument) => OpenApiDocument;
}

export interface OpenApiHandle {
  /** The served document (built on first use, after routes compile). */
  document(): OpenApiDocument;
}
