import { BUILD_TARGET, BUILD_TARGET_EXAMPLES } from '../cli.constants';
import type { BunavelConfig } from '../interfaces/config.interface';
import { CliError } from '../utils/logger';

type Check = (value: unknown) => string | undefined;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const str: Check = (v) =>
  typeof v === 'string' && v.length > 0 ? undefined : 'must be a non-empty string';
const bool: Check = (v) => (typeof v === 'boolean' ? undefined : 'must be true or false');
const oneOf =
  (...values: string[]): Check =>
  (v) =>
    values.includes(v as string)
      ? undefined
      : `must be one of ${values.map((x) => `'${x}'`).join(', ')}`;
const strings: Check = (v) =>
  Array.isArray(v) && v.every((x) => typeof x === 'string')
    ? undefined
    : 'must be an array of strings';
const relPath: Check = (v) =>
  str(v) ??
  ((v as string).startsWith('/') || (v as string).split(/[\\/]/).includes('..')
    ? 'must be a path inside the workspace (relative, no "..")'
    : undefined);
const scope: Check = (v) =>
  typeof v === 'string' && /^@[a-z0-9][a-z0-9._-]*$/.test(v) ? undefined : "must look like '@app'";
const target: Check = (v) =>
  typeof v === 'string' && BUILD_TARGET.test(v)
    ? undefined
    : `must be 'bun' or a compile target: ${BUILD_TARGET_EXAMPLES}`;
const record: Check = (v) =>
  isObject(v) && Object.values(v).every((x) => typeof x === 'string')
    ? undefined
    : 'must map names to strings';

const relPaths: Check = (v) =>
  strings(v) ?? (v as string[]).map(relPath).find((issue) => issue !== undefined);

const BUILD: Record<string, Check> = {
  outdir: relPath,
  assets: relPaths,
  minify: bool,
  sourcemap: oneOf('none', 'linked', 'external', 'inline'),
  bytecode: bool,
  compile: bool,
  target,
  external: strings,
  define: record,
};
const PROJECT: Record<string, Check> = {
  type: oneOf('app', 'library', 'application'),
  root: relPath,
  sourceRoot: relPath,
  entryFile: str,
};
const TOP: Record<string, Check> = {
  $schema: str,
  sourceRoot: relPath,
  entryFile: str,
  monorepo: bool,
  defaultProject: str,
  libraryScope: scope,
};

/** Closest key by edit distance, for "did you mean" hints. */
function suggest(key: string, keys: string[]): string {
  const dist = (a: string, b: string) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [
      i,
      ...Array<number>(b.length).fill(0),
    ]);
    for (let j = 1; j <= b.length; j++) d[0]![j] = j;
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++)
        d[i]![j] = Math.min(
          d[i - 1]![j]! + 1,
          d[i]![j - 1]! + 1,
          d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
    return d[a.length]![b.length]!;
  };
  const best = keys
    .map((k) => [k, dist(key.toLowerCase(), k.toLowerCase())] as const)
    .sort((a, b) => a[1] - b[1])[0];
  return best && best[1] <= 3 ? ` (did you mean "${best[0]}"?)` : '';
}

function checkShape(
  value: unknown,
  shape: Record<string, Check>,
  path: string,
  issues: string[],
  nested: Record<string, (v: unknown, p: string) => void> = {},
) {
  if (!isObject(value)) {
    issues.push(`${path || 'the config'} must be an object`);
    return;
  }
  const known = [...Object.keys(shape), ...Object.keys(nested)];
  for (const [key, v] of Object.entries(value)) {
    const at = path ? `${path}.${key}` : key;
    if (v === undefined) continue;
    if (shape[key]) {
      const problem = shape[key]!(v);
      if (problem) issues.push(`${at} ${problem} (got ${JSON.stringify(v)})`);
    } else if (nested[key]) {
      nested[key]!(v, at);
    } else {
      issues.push(`${at} is not a known option${suggest(key, known)}`);
    }
  }
}

/**
 * Checks a loaded config and throws one error listing every problem, each with its path:
 * `bunavel.config.ts: projects.api.type must be one of 'app', 'library' (got "service")`.
 * Normalizes Nest's `type: 'application'` to `'app'`.
 */
export function validateConfig(raw: unknown, file: string): BunavelConfig {
  const issues: string[] = [];
  const generate = (v: unknown, p: string) => checkShape(v, { spec: bool, flat: bool }, p, issues);
  const build = (v: unknown, p: string) => checkShape(v, BUILD, p, issues);
  const start = (v: unknown, p: string) => checkShape(v, { envFile: strings }, p, issues);
  const projects = (v: unknown, p: string) => {
    if (!isObject(v)) return void issues.push(`${p} must map project names to projects`);
    for (const [name, project] of Object.entries(v)) {
      if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name))
        issues.push(`${p}.${name}: project names use letters, digits, ".", "_" and "-"`);
      checkShape(project, PROJECT, `${p}.${name}`, issues, { build });
      if (isObject(project)) {
        for (const required of ['type', 'root', 'sourceRoot']) {
          if (project[required] === undefined) issues.push(`${p}.${name}.${required} is required`);
        }
      }
    }
  };
  checkShape(raw, TOP, '', issues, { generateOptions: generate, build, start, projects });
  const config = (isObject(raw) ? raw : {}) as BunavelConfig;
  if (config.monorepo && !config.projects)
    issues.push('monorepo is true but there is no projects map');
  if (config.defaultProject && config.projects && !config.projects[config.defaultProject]) {
    issues.push(
      `defaultProject "${config.defaultProject}" is not in projects (${Object.keys(config.projects).join(', ') || 'none'})`,
    );
  }
  if (config.defaultProject && config.projects?.[config.defaultProject]?.type === 'library') {
    issues.push(`defaultProject "${config.defaultProject}" is a library; it must be an app`);
  }
  if (issues.length) {
    throw new CliError(`Invalid ${file}:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
  }
  for (const project of Object.values(config.projects ?? {})) {
    if ((project.type as string) === 'application') project.type = 'app';
  }
  return config;
}
