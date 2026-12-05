import type { Application } from '@bunavel/http';
import { createDocument, type OpenApiDocumentOptions } from './document';
import type { OpenApiDocument } from './types';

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

// Major versions pinned, so a breaking UI release can't change the page; scriptUrl overrides.
const SCALAR = 'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1';
const SWAGGER_UI = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5';

const escapeHtml = (s: string) => s.replaceAll(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** A value safe to embed in an inline <script>: JSON, with '<' escaped so '</script>' can't close it. */
const scriptValue = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

/** The docs page HTML for a document served at `specUrl`. */
export function docsHtml(specUrl: string, options: DocsUiOptions & { title: string }): string {
  const title = escapeHtml(options.title);
  if (options.ui === 'swagger-ui') {
    const css = escapeHtml(options.cssUrl ?? `${SWAGGER_UI}/swagger-ui.css`);
    const js = escapeHtml(options.scriptUrl ?? `${SWAGGER_UI}/swagger-ui-bundle.js`);
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="${css}">
</head>
<body>
<div id="swagger-ui"></div>
<script src="${js}" crossorigin></script>
<script>
window.ui = SwaggerUIBundle({ url: ${scriptValue(specUrl)}, dom_id: '#swagger-ui' });
</script>
</body>
</html>
`;
  }
  const js = escapeHtml(options.scriptUrl ?? SCALAR);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
</head>
<body>
<div id="app"></div>
<script src="${js}"></script>
<script>
Scalar.createApiReference('#app', { url: ${scriptValue(specUrl)} });
</script>
</body>
</html>
`;
}

/** GET/HEAD only. Mounted with `exact`, so it sees just `path` and `path/`. */
function getOnly(respond: () => Response): (req: Request) => Response {
  return (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return Response.json(
        { statusCode: 405, message: 'Method Not Allowed' },
        { status: 405, headers: { allow: 'GET, HEAD' } },
      );
    }
    return respond();
  };
}

function checkPath(path: string, what: string): string {
  // Literal paths only: one the URL parser would rewrite (spaces, non-ASCII, '..') or with
  // '%' escapes could never be requested as written.
  const parsed = URL.canParse(path, 'http://x') ? new URL(path, 'http://x').pathname : undefined;
  if (!path.startsWith('/') || path === '/' || /\/\/|[*:?#%]/.test(path) || parsed !== path) {
    throw new Error(
      `OpenApiModule.setup(): invalid ${what} '${path}': use a literal path like '/docs'`,
    );
  }
  return path.replace(/\/$/, '');
}

/**
 * Nest's `SwaggerModule`, for bunavel: build an OpenAPI 3.1 document from the routes, and
 * serve it with an optional docs page.
 *
 *   OpenApiModule.setup(app, { info: { title: 'Cats', version: '1.0.0' } }); // /openapi.json + /docs
 *   const doc = OpenApiModule.createDocument(app, { info });                  // write it to a file
 */
export const OpenApiModule = {
  createDocument,

  /**
   * Serve the document at `path` (default '/openapi.json') and a docs page (default '/docs').
   * Call before listen(), init() or handle(). Both are exact mounts (the path and `path/`;
   * anything under them is the app's): app.use() middleware runs (CORS, logging), guards
   * don't, and they never appear in the document themselves.
   */
  setup(app: Application, options: OpenApiSetupOptions = {}): OpenApiHandle {
    const { path = '/openapi.json', docs = {}, transform, ...documentOptions } = options;
    const specPath = checkPath(path, 'path');
    let document: OpenApiDocument | undefined;
    let json: string | undefined;
    const handle: OpenApiHandle = {
      document: () => {
        if (!document) {
          const built = createDocument(app, documentOptions);
          document = transform ? transform(built) : built;
        }
        return document;
      },
    };
    app.mount(
      specPath,
      getOnly(() => {
        json ??= JSON.stringify(handle.document());
        return new Response(json, {
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      }),
      { exact: true },
    );
    if (docs !== false) {
      const docsPath = checkPath(docs.path ?? '/docs', 'docs path');
      if (docsPath === specPath) {
        throw new Error(
          `OpenApiModule.setup(): the docs page and the document can't share '${docsPath}'`,
        );
      }
      let html: string | undefined;
      app.mount(
        docsPath,
        getOnly(() => {
          html ??= docsHtml(docs.specUrl ?? specPath, {
            ...docs,
            title: docs.title ?? handle.document().info.title,
          });
          return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
        }),
        { exact: true },
      );
    }
    return handle;
  },
};
