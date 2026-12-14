// Reports {, } and < outside code (fences and inline code spans) in .mdx files.
import { Glob } from 'bun';
const dir = Bun.argv[2] ?? `${import.meta.dir}/../content/docs`;

for await (const f of new Glob('**/*.mdx').scan(dir)) {
  const lines = (await Bun.file(`${dir}/${f}`).text()).split('\n');
  let fence: string | null = null;

  lines.forEach((line, i) => {
    const m = line.match(/^\s*(```+|~~~+)/);

    if (m) {
      fence = fence ? (line.trim().startsWith(fence) ? null : fence) : m[1]!;

      return;
    }

    if (fence || i < 4) return;

    // A line that is only an MDX comment, such as {/* prettier-ignore */}, is meant as one.
    if (/^\s*\{\/\*.*\*\/\}\s*$/.test(line)) return;

    const stripped = line.replace(/(`+)[\s\S]*?\1/g, '');

    if (/[{}<]/.test(stripped) && !/^<\/?[A-Z][A-Za-z]*\b/.test(line.trim()))
      console.log(`${f}:${i + 1}: ${line.slice(0, 160)}`);
  });
}
