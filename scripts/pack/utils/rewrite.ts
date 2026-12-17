import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { tokenize, type Token } from '../../../packages/cli/src/utils/ts-scanner';
import { ALLOWED_LITERALS, SCOPE, SOURCE_EXTENSION } from '../pack.constants';
import { exportTarget, type WorkspacePackage } from './workspace';

export interface RewriteContext {
  /** The output root (the published package's folder). */
  out: string;
  internal: Map<string, WorkspacePackage>;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

const transpilers = {
  ts: new Bun.Transpiler({ loader: 'ts' }),
  tsx: new Bun.Transpiler({ loader: 'tsx' }),
};

/** `/// <reference types="@bunavel/..." />`: a type reference to a workspace package. */
const TYPES_REFERENCE = /^(\/\/\/\s*<reference\s+)types=(["'])(@bunavel\/[^"']+)\2/;

/** A relative specifier from `fromDir` to `file`, without its source extension. */
function relativeSpecifier(fromDir: string, file: string, keepExtension = false): string {
  const path = relative(fromDir, file).split(sep).join('/');
  const spec = keepExtension ? path : path.replace(SOURCE_EXTENSION, '');

  return spec.startsWith('.') ? spec : `./${spec}`;
}

/**
 * Whether the string token `code[k]` is a module specifier: `from '...'` (imports, re-exports,
 * `import type`), `import '...'`, `import('...')` (dynamic and `typeof import()`),
 * `require('...')` or `declare module '...'`. Comments are already filtered out of `code`.
 */
function isSpecifier(code: Token[], k: number): boolean {
  const prev = code[k - 1]?.text;
  const before = code[k - 2]?.text;

  if (prev === 'from' || prev === 'import') return true;

  if (prev === '(') return before === 'import' || before === 'require';

  return prev === 'module' && before === 'declare';
}

/**
 * `source` (the file `file` of `pkg`) as it is published at `outFile`: every `@bunavel/*`
 * specifier points at the file its package's `exports` maps it to, and the package's own
 * `../package.json` at bunavel's. Relative imports must stay inside the package's `src/`.
 * Only real specifiers change: comments and other strings are left as written. Throws, naming
 * the file, for anything it can't map.
 */
export function rewriteSource(
  source: string,
  file: string,
  pkg: WorkspacePackage,
  outFile: string,
  ctx: RewriteContext,
): string {
  const repo = join(pkg.dir, '..', '..');
  const where = relative(repo, file).split(sep).join('/');
  const outDir = dirname(outFile);
  const srcDir = join(pkg.dir, 'src');
  let tokens: Token[];

  try {
    tokens = tokenize(source);
  } catch (error) {
    throw new Error(`${where}: can't tokenize: ${(error as Error).message}`, { cause: error });
  }

  const map = (spec: string): string | undefined => {
    if (spec.startsWith(SCOPE)) {
      try {
        return relativeSpecifier(outDir, join(ctx.out, exportTarget(spec, ctx.internal)));
      } catch (error) {
        throw new Error(`${where}: can't map '${spec}': ${(error as Error).message}`, {
          cause: error,
        });
      }
    }

    if (!spec.startsWith('./') && !spec.startsWith('../')) return undefined;

    const resolved = resolve(dirname(file), spec);

    if (basename(resolved) === 'package.json') {
      if (resolved !== join(pkg.dir, 'package.json'))
        throw new Error(`${where}: '${spec}' is not the package's own package.json`);

      return relativeSpecifier(outDir, join(ctx.out, 'package.json'), true);
    }

    if (resolved !== srcDir && !resolved.startsWith(srcDir + sep))
      throw new Error(`${where}: '${spec}' leaves ${pkg.name}'s src/`);

    return undefined;
  };

  const edits: Edit[] = [];
  const code = tokens.filter((t) => t.kind !== 'comment');
  const allowed = new Set(ALLOWED_LITERALS[where] ?? []);

  code.forEach((t, k) => {
    if (t.kind !== 'string' && t.kind !== 'template') return;

    const value = t.text.slice(1, -1);
    const mapped = t.kind === 'string' && isSpecifier(code, k) ? map(value) : undefined;

    if (mapped !== undefined)
      edits.push({ start: t.start, end: t.end, text: t.text[0] + mapped + t.text[0] });
    else if (value.includes(SCOPE) && !allowed.has(value))
      throw new Error(
        `${where}: '${value}' names a workspace package outside an import; ` +
          'import it statically, or allow the literal in ALLOWED_LITERALS',
      );
  });

  for (const t of tokens) {
    const ref = t.kind === 'comment' ? TYPES_REFERENCE.exec(t.text) : null;

    if (!ref) continue;

    const target = join(ctx.out, exportTarget(ref[3]!, ctx.internal));
    const path = relativeSpecifier(outDir, target, true);

    edits.push({
      start: t.start,
      end: t.start + ref[0].length,
      text: `${ref[1]}path=${ref[2]}${path}${ref[2]}`,
    });
  }

  let out = source;

  for (const edit of edits.sort((a, b) => b.start - a.start))
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);

  verify(out, file, where);

  return out;
}

/** No `@bunavel/*` import is left, as Bun's own scanner sees the file. */
function verify(code: string, file: string, where: string): void {
  const transpiler = file.endsWith('x') ? transpilers.tsx : transpilers.ts;
  const left = transpiler
    // The scanner doesn't take a shebang (the bin's first line).
    .scanImports(code.replace(/^#!.*/, ''))
    .map((imp) => imp.path)
    .filter((path) => path.startsWith(SCOPE));

  if (left.length) throw new Error(`${where}: unmapped imports left: ${left.join(', ')}`);
}
