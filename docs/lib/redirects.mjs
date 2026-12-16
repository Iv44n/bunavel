// Pages that moved; the old URLs may be linked from outside the site. This list is the one source
// for both servers: `next dev` reads it in next.config.mjs, and scripts/postbuild.ts writes it to
// `out/_redirects` for Cloudflare Pages. Plain `.mjs` so the Next.js config can import it.

/** @type {[from: string, to: string, pages?: string[]][]} `{page}` stands for each of `pages`. */
const moves = [
  [
    '/docs/http/webhooks-{page}',
    '/docs/http/webhooks/{page}',
    ['deliveries', 'security', 'receiving', 'testing'],
  ],
  ['/docs/reliability/durable-workflows', '/docs/reliability/workflows'],
  [
    '/docs/reliability/workflow-{page}',
    '/docs/reliability/workflows/{page}',
    ['waits', 'compensation', 'schedules', 'operations'],
  ],
  ['/docs/application/inngest-{page}', '/docs/application/inngest/{page}', ['connect', 'testing']],
  ['/docs/application/{page}', '/docs/data/{page}', ['redis', 'caching']],
];

/**
 * Every moved URL with its new one, including the Markdown copy of each page (`/docs/<page>.md`),
 * which moved with it.
 * @type {{ source: string; destination: string }[]}
 */
export const redirects = moves
  .flatMap(([from, to, pages = ['']]) =>
    pages.map((page) => [from.replace('{page}', page), to.replace('{page}', page)]),
  )
  .flatMap(([source, destination]) => [
    { source, destination },
    { source: `${source}.md`, destination: `${destination}.md` },
  ]);
