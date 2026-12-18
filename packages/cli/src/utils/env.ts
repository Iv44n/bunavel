import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The `.env` files Bun loads by default in `dir`, lowest precedence first (Bun's own order). */
export function defaultEnvFiles(dir: string, nodeEnv = process.env.NODE_ENV): string[] {
  const mode = nodeEnv === 'production' || nodeEnv === 'test' ? nodeEnv : 'development';
  const names = ['.env', `.env.${mode}`, ...(mode === 'test' ? [] : ['.env.local'])];

  names.push(`.env.${mode}.local`);

  return names.map((n) => join(dir, n)).filter((f) => existsSync(f));
}

/**
 * `KEY=value` pairs of a dotenv file: `export` prefixes, quotes and `#` comments handled.
 * A value with an unescaped `$` is marked as expanded: Bun substitutes variables in it.
 */
export function parseEnvFile(text: string): Map<string, { value: string; expanded: boolean }> {
  const out = new Map<string, { value: string; expanded: boolean }>();

  for (const line of text.split(/\r\n|\r|\n/)) {
    // Match only the key: a trailing `\s*(.*)$` would backtrack over long space runs.
    const m = /^\s*(?:export\s+)?([\w.-]+)\s*[=:]/.exec(line);

    if (!m) continue;

    let raw = line.slice(m[0].length).trim();
    const quote = raw[0];

    if ((quote === '"' || quote === "'" || quote === '`') && raw.indexOf(quote, 1) > 0) {
      raw = raw.slice(1, raw.indexOf(quote, 1));
    } else {
      raw = stripComment(raw);
    }

    out.set(m[1]!, { value: raw, expanded: quote !== "'" && /(^|[^\\])\$/.test(raw) });
  }

  return out;
}

/**
 * The environment for the app's `bun` process. The child loads its own env files: the defaults
 * in its folder, or exactly the `--env-file`s given (which replace the defaults).
 *
 * The bins run as `bun --no-env-file` (their shebang, honoured by the .bin link, `bunx` and
 * `bun run`), so normally this process loaded nothing and its environment passes on untouched.
 * Started as `bun path/to/bin.ts`, Bun did load `.env` into it; then variables whose value is
 * exactly what a default `.env` file in `dir` says are left out, so they can't beat
 * `--env-file`. Values Bun expanded (`${...}`) can't be compared, and a shell variable is never
 * removed on a guess: those stay.
 */
export function childEnv(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  execArgv: string[] = process.execArgv,
): Record<string, string> {
  const result: Record<string, string> = {};

  for (const [k, v] of Object.entries(env)) if (v !== undefined) result[k] = v;

  if (execArgv.includes('--no-env-file')) return result;

  for (const file of defaultEnvFiles(dir, env.NODE_ENV)) {
    for (const [key, { value, expanded }] of parseEnvFile(readFileSync(file, 'utf8'))) {
      if (!expanded && result[key] === value) delete result[key];
    }
  }

  return result;
}

/** Cuts an unquoted value at the first `#` that follows whitespace, and that whitespace. */
function stripComment(raw: string): string {
  for (let i = 1; i < raw.length; i++) {
    if (raw[i] !== '#' || !/\s/.test(raw[i - 1]!)) continue;

    let start = i - 1;

    while (start > 0 && /\s/.test(raw[start - 1]!)) start--;

    return raw.slice(0, start);
  }

  return raw;
}
