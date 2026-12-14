// Runs a step for every app under samples/ and tutorials/ that has its own config:
//   bun scripts/samples.ts generate    # prisma generate for each prisma/schema.prisma
//   bun scripts/samples.ts typecheck   # tsc --noEmit -p for each tsconfig (monorepo apps and libs too)
import { Glob } from 'bun';

const step = process.argv[2];

if (step !== 'generate' && step !== 'typecheck') {
  console.error('usage: bun scripts/samples.ts generate|typecheck');
  process.exit(2);
}

const patterns =
  step === 'generate'
    ? ['*/*/prisma/schema.prisma']
    : ['*/*/tsconfig.json', '*/*/apps/*/tsconfig.app.json', '*/*/libs/*/tsconfig.lib.json'];

const files: string[] = [];

for (const root of ['samples', 'tutorials']) {
  for (const pattern of patterns) {
    for await (const file of new Glob(pattern.replace('*/', `${root}/`)).scan('.'))
      files.push(file);
  }
}

const command = (file: string) =>
  step === 'generate'
    ? ['bunx', 'prisma', 'generate', '--schema', file]
    : ['bunx', 'tsc', '--noEmit', '-p', file];

const results = await Promise.all(
  files.sort().map(async (file) => {
    const proc = Bun.spawn(command(file), { stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    return { file, code, output: out + err };
  }),
);

const failed = results.filter((r) => r.code !== 0);

for (const r of failed) console.error(`✗ ${r.file}\n${r.output}`);

console.log(`${step}: ${results.length - failed.length} of ${results.length} ok`);
process.exit(failed.length > 0 ? 1 : 0);
