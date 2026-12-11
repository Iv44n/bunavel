import { CryptoHasher } from 'bun';

/**
 * The GraphiQL page: GraphiQL 6 loaded from esm.sh at pinned versions, as in GraphiQL's own
 * CDN example. Nothing is bundled into the app. The page's own inline scripts are allowed by
 * hash in its Content-Security-Policy, and other scripts only from esm.sh; the modules esm.sh
 * serves aren't integrity-checked (their transitive imports can't be pinned from here), which
 * is why the page is off in production unless `graphiql: true` asks for it.
 */
const GRAPHIQL = 'graphiql@6.1.0';
const REACT_UI = '@graphiql/react@1.1.0';

const IMPORTS = {
  react: 'https://esm.sh/react@19.3.1',
  'react/': 'https://esm.sh/react@19.3.1/',
  'react-dom': 'https://esm.sh/react-dom@19.3.1',
  'react-dom/': 'https://esm.sh/react-dom@19.3.1/',
  graphiql: `https://esm.sh/${GRAPHIQL}?standalone&external=react,react-dom,@graphiql/react,graphql`,
  'graphiql/': `https://esm.sh/${GRAPHIQL}/`,
  'graphiql/setup-workers/esm.sh': `https://esm.sh/${GRAPHIQL}/setup-workers/esm.sh?deps=${REACT_UI}`,
  '@graphiql/react': `https://esm.sh/${REACT_UI}?standalone&external=react,react-dom,graphql,@graphiql/toolkit,@emotion/is-prop-valid`,
  '@graphiql/toolkit': 'https://esm.sh/@graphiql/toolkit@1.0.1?standalone&external=graphql',
  graphql: 'https://esm.sh/graphql@17.1.0',
  'graphql-ws': 'https://esm.sh/graphql-ws@6.5.0?external=graphql',
  '@emotion/is-prop-valid': 'data:text/javascript,',
};

const CSS = `https://esm.sh/${GRAPHIQL}/dist/style.css`;

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** JSON that is safe inside a <script> element. */
const scriptJson = (value: unknown): string =>
  JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');

const sha256 = (text: string): string =>
  `'sha256-${new CryptoHasher('sha256').update(text).digest('base64')}'`;

/** The page for an endpoint at `path`, with its CSP; `subscriptions` adds a graphql-ws client. */
export function graphiqlPage(
  path: string,
  title: string,
  subscriptions: boolean,
): { html: string; csp: string } {
  const importMap = scriptJson({ imports: IMPORTS });
  const app = `
import React from 'react';
import ReactDOM from 'react-dom/client';
import { GraphiQL } from 'graphiql';
import { createTransport } from '@graphiql/toolkit';
import 'graphiql/setup-workers/esm.sh';
const url = new URL(${scriptJson(path)}, location.href);
let subscriptionClient;
if (${subscriptions ? 'true' : 'false'}) {
  const { createClient } = await import('graphql-ws');
  const ws = new URL(url);
  ws.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  subscriptionClient = createClient({ url: ws.href });
}
const transport = createTransport({ url: url.href, method: 'POST', supportedMethods: ['GET', 'POST'], subscriptionClient });
ReactDOM.createRoot(document.getElementById('graphiql')).render(
  React.createElement(GraphiQL, { transport, defaultEditorToolsVisibility: true }),
);
`;
  const csp = [
    "default-src 'none'",
    `script-src https://esm.sh ${sha256(importMap)} ${sha256(app)}`,
    "style-src https://esm.sh 'unsafe-inline'",
    'font-src https://esm.sh data:',
    "img-src 'self' https://esm.sh data:",
    'worker-src blob: https://esm.sh',
    "connect-src 'self' https://esm.sh ws: wss:",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body { margin: 0; } #graphiql { height: 100dvh; }</style>
<link rel="stylesheet" href="${CSS}" crossorigin="anonymous">
<script type="importmap">${importMap}</script>
<script type="module">${app}</script>
</head>
<body>
<div id="graphiql">Loading GraphiQL…</div>
</body>
</html>
`;

  return { html, csp };
}
