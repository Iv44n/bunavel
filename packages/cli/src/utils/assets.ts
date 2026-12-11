import { existsSync, statSync } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { CliError } from './logger';

/**
 * Copies `build.assets` (files, folders or globs, relative to `root`) into `outdir`, keeping
 * their relative paths, and returns the files copied. A bundle or executable finds them next to
 * itself: `join(import.meta.dir, 'public')` for a bundle, `join(dirname(process.execPath),
 * 'public')` for an executable (whose `import.meta.dir` points inside its embedded filesystem).
 * Globs skip the output folder and node_modules.
 */
export async function copyAssets(root: string, patterns: string[], outdir: string) {
  const files = new Set<string>();

  for (const pattern of patterns) {
    const path = join(root, pattern);

    if (!/[*?[{]/.test(pattern)) {
      if (!existsSync(path)) throw new CliError(`build.assets: ${pattern} not found in ${root}.`);

      if (!statSync(path).isDirectory()) {
        files.add(pattern);
        continue;
      }
    }

    const glob = /[*?[{]/.test(pattern) ? pattern : `${pattern.replace(/\/$/, '')}/**/*`;

    for (const file of new Bun.Glob(glob).scanSync({ cwd: root, dot: true })) {
      // Never the output itself (a `**` would copy dist into dist, again on every build) or
      // installed packages.
      const abs = resolve(root, file);

      if (abs === outdir || abs.startsWith(outdir + sep)) continue;

      if (file.split(/[\\/]/).includes('node_modules')) continue;

      files.add(file);
    }
  }

  for (const file of files) {
    const to = join(outdir, file);

    await mkdir(dirname(to), { recursive: true });
    await copyFile(join(root, file), to);
  }

  return [...files];
}
