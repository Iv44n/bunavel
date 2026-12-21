import { dirname, relative } from 'node:path';
import type { RouteDefinition } from '@bunavel/http';
import { CLIENT_METHODS, ROUTE_MAP_HEADER } from '../client.constants';
import type { ControllerSource } from '../interfaces';

/** The controller routes a typed client can call: plain methods, no SSE streams. */
export function clientRoutes(defs: readonly RouteDefinition[]): RouteDefinition[] {
  return defs.filter(
    (d) => d.kind === 'controller' && d.controller && !d.sse && CLIENT_METHODS.has(d.method),
  );
}

/** An import specifier for `file` from `outFile`'s folder, without the extension. */
function specifier(outFile: string, file: string): string {
  const rel = relative(dirname(outFile), file)
    .replaceAll('\\', '/')
    .replace(/\.(ts|tsx|mts)$/, '');

  return rel.startsWith('.') ? rel : `./${rel}`;
}

const quote = (s: string) => `'${s.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** The map's source: imports of the controllers, then 'METHOD /path': Route<C, 'handler'>. */
export function routeTypesSource(
  routes: readonly RouteDefinition[],
  sources: ReadonlyMap<Function, ControllerSource>,
  outFile: string,
  clientImport: string,
): string {
  // One local name per class; a second class with the same name gets a suffix.
  const local = new Map<Function, string>();
  const taken = new Set<string>(['Route', 'ApiRoutes']);
  const imports: string[] = [];

  for (const route of routes) {
    const controller = route.controller!;
    const source = sources.get(controller)!;

    if (local.has(controller)) continue;

    const isDefault = source.exportName === 'default';
    const base = isDefault
      ? IDENTIFIER.test(controller.name)
        ? controller.name
        : 'DefaultController'
      : source.exportName;
    let name = base;

    for (let i = 2; taken.has(name); i++) name = `${base}${i}`;

    taken.add(name);
    local.set(controller, name);

    const from = quote(specifier(outFile, source.file));

    if (isDefault) imports.push(`import type ${name} from ${from};`);
    else if (name === source.exportName) imports.push(`import type { ${name} } from ${from};`);
    else imports.push(`import type { ${source.exportName} as ${name} } from ${from};`);
  }

  const entries = routes
    .map((r) => {
      const multipart = r.schemas?.files ? ', true' : '';

      return `  ${quote(`${r.method} ${r.path}`)}: Route<${local.get(r.controller!)}, ${quote(r.handler)}${multipart}>;`;
    })
    .sort();

  return [
    ROUTE_MAP_HEADER,
    `import type { Route } from ${quote(clientImport)};`,
    ...imports.sort(),
    '',
    'export type ApiRoutes = {',
    ...entries,
    '};',
    '',
  ].join('\n');
}
