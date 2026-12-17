// Assembles the one package users install, `bunavel`, from the workspace: the @bunavel/*
// packages are internal building blocks that ship inside it, never published on their own.
//   bun scripts/pack-bunavel.ts                  # into dist/npm/bunavel
//   bun scripts/pack-bunavel.ts --out <dir>      # somewhere else (also --out=<dir>)
// Then `bun pm pack` (or publish) from the output folder. Nothing is published here.
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assemble } from './pack/assemble';
import { DEFAULT_OUT } from './pack/pack.constants';

const repo = join(import.meta.dir, '..');

try {
  // Strict: unknown flags, a bare --out and positionals are errors.
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { out: { type: 'string' } },
    strict: true,
    allowPositionals: false,
  });

  if (values.out === '') throw new Error('--out needs a folder');

  const out = values.out === undefined ? join(repo, DEFAULT_OUT) : resolve(values.out);
  const result = assemble(repo, out);
  const peers = Object.keys(result.manifest.peerDependencies ?? {}).length;

  console.log(
    `bunavel@${result.manifest.version}: ${result.files.length} files, ` +
      `${Object.keys(result.manifest.exports ?? {}).length} exports, ${peers} optional peers -> ${result.out}`,
  );
} catch (error) {
  console.error(`pack-bunavel: ${(error as Error).message}`);
  process.exit(1);
}
