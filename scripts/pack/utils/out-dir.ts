import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

/** `path` with symlinks resolved as far as it exists (the rest may not be created yet). */
function real(path: string): string {
  const abs = resolve(path);

  if (existsSync(abs)) return realpathSync(abs);

  const parent = dirname(abs);

  return parent === abs ? abs : join(real(parent), basename(abs));
}

/**
 * Whether `dir` holds a previous assembly: a package.json named `bunavel` with the
 * `bunavel.modules` field only the assembly writes, and no `workspace:` dependency (the source
 * package, packages/bunavel, has those).
 */
function isAssembly(dir: string): boolean {
  let pkg: Record<string, unknown>;

  try {
    pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return false;
  }

  const fields = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
  const workspace = fields.some((f) =>
    Object.values((pkg[f] ?? {}) as Record<string, unknown>).some(
      (v) => typeof v === 'string' && v.startsWith('workspace:'),
    ),
  );
  const marker = (pkg.bunavel as { modules?: unknown } | undefined)?.modules;

  return pkg.name === 'bunavel' && typeof marker === 'object' && marker !== null && !workspace;
}

/**
 * The resolved folder to assemble into, refusing anything that could hold other work: the repo
 * or a folder above it, any part of the repo outside `dist/`, a file, and a folder that is
 * neither empty nor a previous assembly. Nothing is deleted here.
 */
export function checkOut(repo: string, out: string): string {
  const root = real(repo);
  const target = real(out);
  const dist = join(root, 'dist');

  if (target === root || root.startsWith(target + sep) || dirname(target) === target)
    throw new Error(`refusing --out ${out}: it is the repo or a folder above it`);

  if (target.startsWith(root + sep) && !target.startsWith(dist + sep))
    throw new Error(`refusing --out ${out}: inside the repo, only dist/ is assembled into`);

  if (existsSync(target)) {
    if (!statSync(target).isDirectory()) throw new Error(`refusing --out ${out}: not a folder`);

    if (readdirSync(target).length && !isAssembly(target))
      throw new Error(`refusing --out ${out}: not empty and not a previous assembly`);
  }

  return target;
}

/** A fresh folder next to `target` to assemble into, so a failed run leaves `target` alone. */
export function stagingDir(target: string): string {
  const staging = join(dirname(target), `.${basename(target)}.staging-${process.pid}`);

  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });

  return staging;
}

/** Puts the finished `staging` folder in place of `target` (checked again first). */
export function replaceOut(repo: string, target: string, staging: string): void {
  checkOut(repo, target);
  rmSync(target, { recursive: true, force: true });
  renameSync(staging, target);
}
