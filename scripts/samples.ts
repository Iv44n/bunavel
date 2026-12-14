// Runs a step for every app under samples/ and examples/ that has its own config:
//   bun scripts/samples.ts generate    # prisma generate for each prisma/schema.prisma
//   bun scripts/samples.ts typecheck   # tsc --noEmit -p for each tsconfig.json
import { Glob } from 'bun';

const step = process.argv[2];
const files = { generate: 'prisma/schema.prisma', typecheck: 'tsconfig.json' } as const;

if (step !== 'generate' && step !== 'typecheck') {
  console.error('usage: bun scripts/samples.ts generate|typecheck');
  process.exit(2);
}

const dirs: string[] = [];

for (const root of ['samples', 'examples']) {
  for await (const file of new Glob(`${root}/*/${files[step]}`).scan('.')) {
    dirs.push(file.slice(0, -files[step].length - 1));
  }
}

const command = (dir: string) =>
  step === 'generate'
    ? ['bunx', 'prisma', 'generate', '--schema', `${dir}/prisma/schema.prisma`]
    : ['bunx', 'tsc', '--noEmit', '-p', dir];

const results = await Promise.all(
  dirs.sort().map(async (dir) => {
    const proc = Bun.spawn(command(dir), { stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    return { dir, code, output: out + err };
  }),
);

const failed = results.filter((r) => r.code !== 0);

for (const r of failed) console.error(`✗ ${r.dir}\n${r.output}`);

console.log(`${step}: ${results.length - failed.length} of ${results.length} ok`);
process.exit(failed.length > 0 ? 1 : 0);
