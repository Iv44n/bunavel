// Reports {, } and < outside code (fences and inline code spans) in .mdx files, and exits 1 if
// there are any. Scans content/docs and content/blog, or the folders given as arguments.
import { Glob } from 'bun';
import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const content = resolve(import.meta.dir, '../content');
const dirs = Bun.argv.length > 2 ? Bun.argv.slice(2) : [`${content}/docs`, `${content}/blog`];
let bad = 0;

for (const dir of dirs.map((d) => resolve(d))) {
  if (!existsSync(dir)) {
    console.error(`check-mdx: ${dir} does not exist`);
    process.exit(2);
  }

  for await (const f of new Glob('**/*.mdx').scan(dir)) {
    const path = `${dir}/${f}`;
    const lines = (await Bun.file(path).text()).split('\n');
    // relative to the working directory when the file is inside it, else absolute
    const rel = relative(process.cwd(), path);
    const name = rel.startsWith('..') ? path : rel;
    // the frontmatter block, from the opening --- to the closing one
    const frontmatterEnd = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
    let fence: string | null = null;

    lines.forEach((line, i) => {
      const m = line.match(/^\s*(```+|~~~+)/);

      if (m) {
        fence = fence ? (line.trim().startsWith(fence) ? null : fence) : m[1]!;

        return;
      }

      if (fence || i <= frontmatterEnd) return;

      // A line that is only an MDX comment, such as {/* prettier-ignore */}, is meant as one.
      if (/^\s*\{\/\*.*\*\/\}\s*$/.test(line)) return;

      const stripped = line.replace(/(`+)[\s\S]*?\1/g, '');

      if (/[{}<]/.test(stripped) && !/^<\/?[A-Z][A-Za-z]*\b/.test(line.trim())) {
        bad++;
        console.log(`${name}:${i + 1}: ${line.slice(0, 160)}`);
      }
    });
  }
}

process.exit(bad ? 1 : 0);
