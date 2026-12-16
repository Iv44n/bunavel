// Reports /docs and /blog links (and #anchors) in content/docs and content/blog that point at no
// page or no heading. Takes the content folder, or a docs folder inside one, as an optional argument.
import { Glob } from 'bun';
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

const arg = resolve(Bun.argv[2] ?? `${import.meta.dir}/../content`);

if (!existsSync(arg) || !statSync(arg).isDirectory()) {
  console.error(`check-links: ${arg} is not a folder`);
  process.exit(2);
}

// the content folder holds docs/ and blog/; a docs folder given directly means its parent
const content = existsSync(`${arg}/docs`) || basename(arg) !== 'docs' ? arg : dirname(arg);
const sections = ['docs', 'blog'].filter((section) => existsSync(`${content}/${section}`));

if (!sections.length) {
  console.error(`check-links: ${content} has no docs or blog folder`);
  process.exit(2);
}

const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^\p{L}\p{N}_\- ]/gu, '')
    .replace(/ /g, '-');

const pages = new Map<string, Set<string>>();
const files: { name: string; text: string }[] = [];

for (const section of sections) {
  for await (const f of new Glob('**/*.mdx').scan({
    cwd: `${content}/${section}`,
    onlyFiles: true,
  })) {
    const url = `/${section}/` + f.replace(/\.mdx$/, '').replace(/(^|\/)index$/, '');
    const text = await Bun.file(`${content}/${section}/${f}`).text();
    const ids = new Set<string>();
    let fence = false;

    for (const line of text.split('\n')) {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      else if (!fence && /^#{2,6} /.test(line)) ids.add(slug(line.replace(/^#+ /, '')));
    }

    pages.set(url.replace(/\/$/, ''), ids);
    files.push({ name: `${section}/${f}`, text });
  }
}

// the blog index is a route, not a content file
pages.set('/blog', new Set());

let bad = 0;

for (const { name, text } of files) {
  for (const m of text.matchAll(/\]\((\/(?:docs|blog)[^)\s]*)\)|href="(\/(?:docs|blog)[^"]*)"/g)) {
    const [path, hash] = (m[1] ?? m[2])!.split('#');
    const ids = pages.get(path!.replace(/\/$/, ''));

    if (!ids || (hash && !ids.has(hash))) {
      bad++;
      console.log(`${name}: ${m[1] ?? m[2]}${ids ? ' (no such heading)' : ''}`);
    }
  }
}

process.exit(bad ? 1 : 0);
