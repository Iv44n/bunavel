import { join } from 'node:path';
import type { ControllerSource, LocatedControllers } from '../interfaces';
import { codeOf } from '../utils/code-of';

const SOURCES = new Bun.Glob('**/*.{ts,tsx,mts}');
/** Never imported: dependencies, declarations and test files. */
const SKIP = /(^|\/)(node_modules|__tests__)\/|\.d\.[cm]?ts$|[.-](test|spec)\.[cm]?tsx?$/;

/**
 * Where each controller class is exported from, by identity: files under `srcDir` whose code
 * (comments aside, as Bun's transpiler leaves it) declares `class <Name>` are imported (the app has loaded them already, so
 * this is usually a cache hit), and the export that is the very same class wins. Two classes
 * with one name stay apart.
 */
export async function locateControllers(
  controllers: readonly Function[],
  srcDir: string,
): Promise<LocatedControllers> {
  const sources = new Map<Function, ControllerSource>();
  const failed: string[] = [];

  if (controllers.length === 0) return { sources, failed };

  const wanted = new Set(controllers);
  const names = [...new Set(controllers.map((c) => c.name))].map((n) => n.replaceAll('$', '\\$'));
  const declares = new RegExp(`\\bclass\\s+(${names.join('|')})\\b`);

  for await (const rel of SOURCES.scan({ cwd: srcDir })) {
    if (SKIP.test(rel.replaceAll('\\', '/'))) continue;

    const file = join(srcDir, rel);

    if (!declares.test(codeOf(await Bun.file(file).text(), rel))) continue;

    let exports: Record<string, unknown>;

    try {
      exports = (await import(file)) as Record<string, unknown>;
    } catch (error) {
      failed.push(`${file}: ${(error as Error)?.message ?? String(error)}`);
      continue;
    }

    for (const [exportName, value] of Object.entries(exports)) {
      if (typeof value === 'function' && wanted.has(value) && !sources.has(value))
        sources.set(value, { file, exportName });
    }
  }

  return { sources, failed };
}
