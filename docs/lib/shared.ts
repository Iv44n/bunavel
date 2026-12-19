import { createGetUrl } from 'fumadocs-core/source';

export const appName = 'bunavel';
// The site's public origin, for absolute URLs (feeds, Open Graph images).
export const siteUrl = process.env.SITE_URL ?? 'https://bunavel.com';
export const docsRoute = '/docs';
export const docsImageRoute = '/og/docs';

// The repository the "Edit on GitHub" and header links point at (the links work once the
// repository is public). While `user` is empty, the site shows no GitHub links.
export const gitConfig = {
  user: 'faithfulojebiyi',
  repo: 'bunavel',
  branch: 'main',
};

export const repoUrl = gitConfig.user
  ? `https://github.com/${gitConfig.user}/${gitConfig.repo}`
  : undefined;

// The docs live in docs/content/docs inside the framework repository.
export function editUrl(pagePath: string): string | undefined {
  if (!repoUrl) return undefined;

  return `${repoUrl}/blob/${gitConfig.branch}/docs/content/docs/${encodeURI(pagePath)}`;
}

// The project's X (Twitter) account: the header link and the cards' `twitter:site`.
export const xHandle = 'Bunaveljs';
export const xUrl = `https://x.com/${xHandle}`;

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, 'image.png'];

  return { segments, url: getImageUrl(segments, page.locale) };
}
