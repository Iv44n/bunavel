// Reports /docs links (and #anchors) in content/docs that point at no page or no heading.
import { Glob } from 'bun';

const dir = Bun.argv[2] ?? `${import.meta.dir}/../content/docs`;
const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^\p{L}\p{N}_\- ]/gu, '')
    .replace(/ /g, '-');

const pages = new Map<string, Set<string>>();

for await (const f of new Glob('**/*.mdx').scan(dir)) {
  const url = '/docs/' + f.replace(/\.mdx$/, '').replace(/(^|\/)index$/, '');
  const text = await Bun.file(`${dir}/${f}`).text();
  const ids = new Set<string>();
  let fence = false;

  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence && /^#{2,6} /.test(line)) ids.add(slug(line.replace(/^#+ /, '')));
  }

  pages.set(url.replace(/\/$/, ''), ids);
}

let bad = 0;

for await (const f of new Glob('**/*.mdx').scan(dir)) {
  const text = await Bun.file(`${dir}/${f}`).text();

  for (const m of text.matchAll(/\]\((\/docs[^)\s]*)\)|href="(\/docs[^"]*)"/g)) {
    const [path, hash] = (m[1] ?? m[2])!.split('#');
    const ids = pages.get(path!.replace(/\/$/, ''));

    if (!ids || (hash && !ids.has(hash))) {
      bad++;
      console.log(`${f}: ${m[1] ?? m[2]}${ids ? ' (no such heading)' : ''}`);
    }
  }
}

process.exit(bad ? 1 : 0);
