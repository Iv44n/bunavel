import { createMDX } from 'fumadocs-mdx/next';

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  // Pages that moved; the old URLs may be linked from outside the site.
  async redirects() {
    return (
      [
        [
          '/docs/http/webhooks-:page(deliveries|security|receiving|testing)',
          '/docs/http/webhooks/:page',
        ],
        ['/docs/reliability/durable-workflows', '/docs/reliability/workflows'],
        [
          '/docs/reliability/workflow-:page(waits|compensation|schedules|operations)',
          '/docs/reliability/workflows/:page',
        ],
        ['/docs/application/inngest-:page(connect|testing)', '/docs/application/inngest/:page'],
        ['/docs/application/:page(redis|caching)', '/docs/data/:page'],
      ]
        // the Markdown copy of each page (`/docs/<page>.md`) moved with it
        .flatMap(([source, destination]) => [
          [source, destination],
          [`${source}.md`, `${destination}.md`],
        ])
        .map(([source, destination]) => ({ source, destination, permanent: true }))
    );
  },
  async rewrites() {
    return [
      {
        source: '/docs/:path*.md',
        destination: '/llms.mdx/docs/:path*.md',
      },
      {
        source: '/docs/:path*.txt',
        destination: '/llms.mdx/docs/:path*.txt',
      },
    ];
  },
};

export default withMDX(config);
