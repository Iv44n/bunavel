import type { DocsUiOptions } from './interfaces/openapi-setup-options.interface';
import { SCALAR, SWAGGER_UI } from './openapi.constants';
import { escapeHtml } from './utils/escape-html.util';
import { scriptValue } from './utils/script-value.util';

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
