import type { Application } from '@bunavel/http';
import { docsHtml } from './docs-ui';
import { createDocument } from './document.builder';
import type {
  OpenApiHandle,
  OpenApiSetupOptions,
} from './interfaces/openapi-setup-options.interface';
import type { OpenApiDocument } from './interfaces/open-api-spec.interface';
import { checkPath } from './utils/check-path.util';
import { getOnly } from './utils/get-only.util';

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
