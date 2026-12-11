import { existsSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { MODULE_SUFFIX } from '../cli.constants';
import type { Registration } from '../interfaces/schematic.interface';
import { importPath } from './imports';
import { c, log } from './logger';
import { addToModule } from './module-registrar';
import type { Tree } from './tree';

const moduleGlob = new Bun.Glob(`*${MODULE_SUFFIX}`);

/** `*.module.ts` files directly in `dir`, on disk or pending in the tree. */
function modulesIn(tree: Tree, dir: string): string[] {
  const found = new Set<string>();

  if (existsSync(dir) && tree.isDirectory(dir)) {
    for (const f of moduleGlob.scanSync({ cwd: dir, onlyFiles: true })) found.add(join(dir, f));
  }

  for (const f of tree.files()) if (dirname(f) === dir && f.endsWith(MODULE_SUFFIX)) found.add(f);

  return [...found].sort();
}

/**
 * The module a new class belongs to: the closest `*.module.ts` walking up from the
 * class's folder to the source root. When a folder has several, the one named after the folder
 * wins, then `app.module.ts`; otherwise it's ambiguous and nothing is edited.
 */
export function findNearestModule(
  tree: Tree,
  file: string,
  sourceRoot: string,
): { module?: string; ambiguous?: string[] } {
  // A new module is skipped itself, so it lands in the module above it.
  let dir = dirname(file);

  while (dir === sourceRoot || dir.startsWith(sourceRoot + sep)) {
    const candidates = modulesIn(tree, dir).filter((m) => m !== file);

    if (candidates.length === 1) return { module: candidates[0] };

    if (candidates.length > 1) {
      const named = candidates.find((m) => basename(m) === `${basename(dir)}${MODULE_SUFFIX}`);
      const app = candidates.find((m) => basename(m) === `app${MODULE_SUFFIX}`);

      if (named ?? app) return { module: named ?? app };

      return { ambiguous: candidates };
    }

    if (dir === sourceRoot) break;

    dir = dirname(dir);
  }

  return {};
}

/** Registers each class in its nearest module. Returns manual steps for those it couldn't edit. */
export async function registerAll(
  tree: Tree,
  registrations: Registration[],
  sourceRoot: string,
): Promise<string[]> {
  const notes: string[] = [];

  for (const reg of registrations) {
    const { module, ambiguous } = findNearestModule(tree, reg.file, sourceRoot);
    const manual = (target: string, reason: string) =>
      notes.push(
        `${c.yellow('Not registered')}: ${reason}. Add it to ${target} yourself:\n` +
          `  import { ${reg.className} } from '${module ? importPath(module, reg.file) : tree.rel(reg.file)}';\n` +
          `  @Module({ ${reg.array}: [${reg.className}] })`,
      );

    if (!module) {
      if (ambiguous)
        manual(
          'one of them',
          `several modules next to it (${ambiguous.map((m) => tree.rel(m)).join(', ')})`,
        );
      else manual('a module', 'no module found above it');

      continue;
    }

    const source = (await tree.read(module))!;
    const result = addToModule(source, {
      className: reg.className,
      importPath: importPath(module, reg.file),
      array: reg.array,
    });

    if (!result.ok) {
      manual(tree.rel(module), `couldn't edit ${tree.rel(module)} safely (${result.reason})`);
      continue;
    }

    if (result.changed) await tree.overwrite(module, result.content);
  }

  return notes;
}

export function printNotes(notes: string[]): void {
  for (const note of notes) log.info(note);
}
