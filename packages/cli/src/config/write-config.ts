import { basename, join } from 'node:path';
import type { BunavelConfig, LoadedConfig } from '../interfaces/config.interface';
import { CliError, log } from '../utils/logger';
import { matching, tokenize } from '../utils/ts-scanner';

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** A value as a TypeScript literal in the repo's style: single quotes, trailing commas, 2 spaces. */
export function toTsLiteral(value: unknown, indent = ''): string {
  const inner = indent + '  ';

  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';

    const items = value.map((v) => toTsLiteral(v, inner));
    const flat = `[${items.join(', ')}]`;

    if (flat.length <= 60 && !flat.includes('\n')) return flat;

    return `[\n${items.map((i) => `${inner}${i},`).join('\n')}\n${indent}]`;
  }

  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);

    if (entries.length === 0) return '{}';

    const lines = entries.map(([k, v]) => {
      const key = IDENT.test(k) ? k : `'${k.replaceAll("'", "\\'")}'`;

      return `${inner}${key}: ${toTsLiteral(v, inner)},`;
    });

    return `{\n${lines.join('\n')}\n${indent}}`;
  }

  if (typeof value === 'string')
    return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

  return JSON.stringify(value);
}

export const newConfigFile = (config: BunavelConfig) =>
  `import { defineConfig } from 'bunavel/cli';\n\nexport default defineConfig(${toTsLiteral(config)});\n`;

/**
 * The config file rewritten with `next`. JSON files are re-serialized. TypeScript files are
 * edited only when the object passed to `defineConfig()` (or `export default`) is plain data,
 * checked by parsing it as JSON5 with Bun's built-in parser; anything computed (an env lookup,
 * a spread, a function) would be lost, so then it throws with the object to paste instead.
 */
export async function renderConfig(
  loaded: LoadedConfig,
  next: BunavelConfig,
): Promise<{ file: string; content: string }> {
  if (!loaded.file)
    return { file: join(loaded.root, 'bunavel.config.ts'), content: newConfigFile(next) };

  if (loaded.file.endsWith('.json')) {
    return { file: loaded.file, content: JSON.stringify(next, null, 2) + '\n' };
  }

  const src = await Bun.file(loaded.file).text();
  const manual = (reason: string) =>
    new CliError(
      `Can't update ${basename(loaded.file!)} automatically (${reason}). Make its config:\n${toTsLiteral(next)}`,
    );
  const tokens = tokenize(src);
  let open = -1;

  for (let k = 0; k < tokens.length - 2; k++) {
    const t = tokens[k]!;

    if (t.text === 'defineConfig' && tokens[k + 1]!.text === '(' && tokens[k + 2]!.text === '{') {
      open = k + 2;
      break;
    }

    if (t.text === 'export' && tokens[k + 1]!.text === 'default' && tokens[k + 2]!.text === '{') {
      open = k + 2;
      break;
    }
  }

  if (open < 0) throw manual('no defineConfig({...}) or export default {...} found');

  const close = matching(tokens, open);
  const literal = src.slice(tokens[open]!.start, tokens[close]!.end);

  if (tokens.slice(open, close).some((t) => t.kind === 'comment')) {
    log.warn(
      `${basename(loaded.file)} has comments in its config object; rewriting it drops them.`,
    );
  }

  try {
    Bun.JSON5.parse(literal);
  } catch {
    throw manual('its config object is computed, not plain data');
  }

  const lineStart = src.lastIndexOf('\n', tokens[open]!.start) + 1;
  const indent = /^[ \t]*/.exec(src.slice(lineStart))![0];
  const content =
    src.slice(0, tokens[open]!.start) + toTsLiteral(next, indent) + src.slice(tokens[close]!.end);

  return { file: loaded.file, content };
}
