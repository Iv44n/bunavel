import { createMDX } from 'fumadocs-mdx/next';
import { redirects } from './lib/redirects.mjs';

const withMDX = createMDX();
const dev = process.env.NODE_ENV === 'development';

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  // `next build` writes a static site to `out/` for Cloudflare Pages (see CLOUDFLARE.md).
  // `next dev` stays a server: in export mode it refuses the `.md` rewrite below.
  output: dev ? undefined : 'export',
  // `/docs/x` is written to `out/docs/x.html`, which Pages serves at `/docs/x`.
  trailingSlash: false,
  // No image server on a static site: images under public/ are served as they are.
  images: { unoptimized: true },
  // A static site has no server for these. In production, scripts/postbuild.ts writes the
  // redirects to `out/_redirects` and puts the Markdown copies at `/docs/<page>.md`.
  ...(dev && {
    async redirects() {
      return redirects.map((redirect) => ({ ...redirect, permanent: true }));
    },
    async rewrites() {
      // (`/docs/<page>.txt` is the page's own client payload in a static build)
      return [{ source: '/docs/:path*.md', destination: '/llms.mdx/docs/:path*.md' }];
    },
  }),
};

export default withMDX(config);
