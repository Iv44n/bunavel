// Runs a step for every app under samples/ and tutorials/ that has its own config:
//   bun scripts/samples.ts generate    # prisma generate for each prisma/schema.prisma
//   bun scripts/samples.ts typecheck   # tsc --noEmit -p for each tsconfig (monorepo apps and libs too)
import { join } from 'node:path';
import { Glob } from 'bun';

// TypeScript 7 by path: the TS 6 package has a `tsc` bin too (see CONTRIBUTING).
const TSC = join(import.meta.dir, '..', 'node_modules', '@typescript', 'native', 'bin', 'tsc');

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
    : ['bun', TSC, '--noEmit', '-p', file];

// A few at a time: each tsc holds a whole program in memory, and CI runners have little of it.
const limit = Math.max(1, Math.min(navigator.hardwareConcurrency, 4));
const queue = files.sort();
const results: Array<{ file: string; code: number; output: string }> = [];

async function worker(): Promise<void> {
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const proc = Bun.spawn(command(file), { stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    results.push({ file, code, output: out + err });
  }
}

await Promise.all(Array.from({ length: limit }, worker));

const failed = results.filter((r) => r.code !== 0);

for (const r of failed) console.error(`✗ ${r.file}\n${r.output}`);

console.log(`${step}: ${results.length - failed.length} of ${results.length} ok`);
process.exit(failed.length > 0 ? 1 : 0);
