import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { CODE_FILE } from './pack.constants';
import { packedManifest } from './utils/manifest';
import { checkOut, replaceOut, stagingDir } from './utils/out-dir';
import { rewriteSource } from './utils/rewrite';
import { workspacePackages, type Manifest, type WorkspacePackage } from './utils/workspace';

export interface AssembleResult {
  out: string;
  manifest: Manifest;
  /** Files written, relative to `out`. */
  files: string[];
}

/** Every file under `dir`, relative to it. */
function listFiles(dir: string): string[] {
  return [...new Bun.Glob('**/*').scanSync({ cwd: dir, dot: false, onlyFiles: true })].sort();
}

/** Copies `pkg`'s `src/` to `out/<pkg.outSrc>`, rewriting code files. */
function copySources(
  pkg: WorkspacePackage,
  out: string,
  internal: Map<string, WorkspacePackage>,
): string[] {
  const srcDir = join(pkg.dir, 'src');
  const written: string[] = [];

  for (const file of listFiles(srcDir)) {
    const from = join(srcDir, file);
    const to = join(out, pkg.outSrc, file);

    mkdirSync(dirname(to), { recursive: true });

    if (CODE_FILE.test(file)) {
      const code = rewriteSource(readFileSync(from, 'utf8'), from, pkg, to, { out, internal });

      writeFileSync(to, code);
      // Keep the mode: the bin is executable.
      chmodSync(to, statSync(from).mode);
    } else {
      copyFileSync(from, to);
    }

    written.push(relative(out, to));
  }

  return written;
}

/** Writes the package into `out`, an empty folder. */
function build(repo: string, out: string): { manifest: Manifest; files: string[] } {
  const { root, internal } = workspacePackages(repo);
  const files = copySources(root, out, internal);

  for (const pkg of internal.values()) files.push(...copySources(pkg, out, internal));

  for (const doc of ['README.md', 'LICENSE']) {
    const from = [join(root.dir, doc), join(repo, doc)].find((f) => existsSync(f));

    if (!from) throw new Error(`no ${doc} in packages/bunavel or the repo root`);

    copyFileSync(from, join(out, doc));
    files.push(doc);
  }

  const manifest = packedManifest(root, internal);

  for (const target of [
    ...Object.values(manifest.exports ?? {}),
    ...Object.values(manifest.bin ?? {}),
  ]) {
    if (typeof target !== 'string' || !existsSync(join(out, target)))
      throw new Error(`export or bin target ${JSON.stringify(target)} is missing from the output`);
  }

  writeFileSync(join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  files.push('package.json');

  return { manifest, files: files.sort() };
}

/**
 * Assembles the publishable `bunavel` package in `outDir` (see {@link checkOut} for what it
 * may replace): packages/bunavel's sources, every `@bunavel/*` package's `src/` under
 * `src/internal/<name>/` with its `@bunavel/*` specifiers rewritten to relative paths, README,
 * LICENSE and a package.json with no `@bunavel/*` dependencies. It is built in a folder next to
 * `outDir` and moved in place only once complete, so a failed run leaves `outDir` as it was.
 */
export function assemble(repo: string, outDir: string): AssembleResult {
  const out = checkOut(repo, outDir);
  const staging = stagingDir(out);

  try {
    const { manifest, files } = build(repo, staging);

    replaceOut(repo, out, staging);

    return { out, manifest, files };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
