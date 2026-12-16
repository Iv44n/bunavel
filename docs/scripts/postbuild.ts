// Finishes the static site in out/ after `next build`, for Cloudflare Pages (see CLOUDFLARE.md).
// A static site has no server to rewrite or redirect URLs, so this script does both with files:
//
// - The Markdown copy of each page is built under `/llms.mdx/docs/...`. It moves to the URL the
//   pages link to, `/docs/<page>.md`, next to the page's `/docs/<page>.html`.
// - The moved pages in lib/redirects.mjs are written to `out/_redirects` as 301s.
import { Glob } from 'bun';
import { mkdir, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { redirects } from '../lib/redirects.mjs';

const out = `${import.meta.dir}/../out`;
const markdown = `${out}/llms.mdx`;

if (!existsSync(`${out}/index.html`)) {
  console.error('postbuild: out/index.html is missing; run `next build` first');
  process.exit(1);
}

if (existsSync(markdown)) {
  // `llms.mdx/docs.md` becomes `docs.md`, `llms.mdx/docs/a/b.md` becomes `docs/a/b.md`
  for await (const file of new Glob('**/*').scan({ cwd: markdown, onlyFiles: true })) {
    if (existsSync(`${out}/${file}`)) {
      console.error(`postbuild: out/${file} already exists; it would be replaced`);
      process.exit(1);
    }

    await mkdir(dirname(`${out}/${file}`), { recursive: true });
    await rename(`${markdown}/${file}`, `${out}/${file}`);
  }

  await rm(markdown, { recursive: true });
} else if (!existsSync(`${out}/docs.md`)) {
  console.error('postbuild: the Markdown copies (out/llms.mdx) are missing');
  process.exit(1);
}

// a page URL also redirects with a trailing slash, which Pages would otherwise answer with a 404
const lines = redirects.flatMap(({ source, destination }) =>
  source.endsWith('.md')
    ? [`${source} ${destination} 301`]
    : [`${source} ${destination} 301`, `${source}/ ${destination} 301`],
);

await Bun.write(
  `${out}/_redirects`,
  `# Written by scripts/postbuild.ts from lib/redirects.mjs; edit that list, not this file.\n${lines.join('\n')}\n`,
);

console.log(`postbuild: moved the Markdown copies to /docs, wrote ${lines.length} redirects`);
