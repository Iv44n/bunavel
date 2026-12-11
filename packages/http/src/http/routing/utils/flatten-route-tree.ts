import type { Class } from '@bunavel/core';
import { joinPath } from '../../../utils/join-path';
import type { RouteTree } from '../interfaces/route-tree.interface';

const nodeOf = (node: RouteTree | Class): RouteTree =>
  typeof node === 'function' ? { path: '', module: node } : node;

/** Refuses malformed trees when RouterModule.register() is called, not at boot. */
export function checkRouteTree(
  routes: readonly (RouteTree | Class)[],
  where = 'RouterModule',
): void {
  if (!Array.isArray(routes)) throw new Error(`${where}.register(): expected an array of routes`);

  for (const raw of routes) {
    const node = nodeOf(raw);

    if (typeof node !== 'object' || node === null || typeof node.path !== 'string')
      throw new Error(`${where}.register(): every route needs a path (a string, '' for none)`);

    if (node.path.includes('*'))
      throw new Error(`${where}.register(): '${node.path}': a module path can't hold a wildcard`);

    if (node.module !== undefined && typeof node.module !== 'function')
      throw new Error(`${where}.register(): '${node.path}': module must be a module class`);

    if (node.children !== undefined) checkRouteTree(node.children, where);
  }
}

/**
 * Each module's full path, parents' paths joined with children's. A module given two
 * different paths (in one tree or across register() calls) is refused: its controllers
 * can live in one place only.
 */
export function flattenRouteTree(
  trees: ReadonlyArray<readonly (RouteTree | Class)[]>,
): Map<Class, string> {
  const paths = new Map<Class, string>();

  const walk = (nodes: readonly (RouteTree | Class)[], base: string) => {
    for (const raw of nodes) {
      const node = nodeOf(raw);
      const full = joinPath(base, node.path);

      if (node.module) {
        const had = paths.get(node.module);

        if (had !== undefined && had !== full) {
          throw new Error(
            `RouterModule: ${node.module.name} is registered at both '${had}' and '${full}'`,
          );
        }

        paths.set(node.module, full);
      }

      if (node.children) walk(node.children, full);
    }
  };

  for (const tree of trees) walk(tree, '');

  return paths;
}
