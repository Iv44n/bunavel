import { findHeader, HEADERS, loadCommand } from '../commands/command.registry';
import { HELP_OPTION, ROOT_OPTIONS } from '../help/help.formatter';
import type { Command, CompletionKind } from '../interfaces/command.interface';
import { shortFlags } from '../utils/args';
import { type Candidate, type Completion, Directive, filterPrefix } from './completion.protocol';
import { SHELLS } from './shells';

/** What the words before the cursor say about a command line. */
interface LineState {
  /** A bare `--` was typed: the rest goes to the app. */
  dashdash: boolean;
  /** Options given, by long name (`--no-flat` counts as `flat`). */
  used: Set<string>;
  positionals: string[];
  /** Values of string options, for `--config` when reading project names. */
  values: Record<string, string>;
  /** The last word is a string option still waiting for its value. */
  pending?: string;
  /** The last word is an option whose value is optional (`--sourcemap`). */
  optional?: string;
}

/** Walks the words after the command name, the way `parseArgs` will read them. */
function scan(command: Command, words: string[]): LineState {
  const state: LineState = { dashdash: false, used: new Set(), positionals: [], values: {} };
  const shorts = shortFlags(command.options);
  const bare = command.bareValues ?? {};

  const takeValue = (name: string, attached?: string) => {
    if (attached !== undefined) state.values[name] = attached;
    else if (bare[name]) state.optional = name;
    else state.pending = name;
  };

  for (const word of words) {
    if (state.pending) {
      state.values[state.pending] = word;
      state.pending = undefined;
      continue;
    }

    const optional = state.optional;

    state.optional = undefined;

    if (word === '--') {
      state.dashdash = true;
      break;
    }

    if (word.startsWith('--')) {
      const eq = word.indexOf('=');
      let name = word.slice(2, eq < 0 ? undefined : eq);

      if (name.startsWith('no-') && command.options[name.slice(3)]?.type === 'boolean')
        name = name.slice(3);

      const spec = name === 'help' ? HELP_OPTION : command.options[name];

      if (!spec) continue;

      state.used.add(name);

      if (spec.type === 'string') takeValue(name, eq < 0 ? undefined : word.slice(eq + 1));

      continue;
    }

    if (/^-[^-]/.test(word)) {
      // `-wd`, or `-pshop` (a string option takes the rest of the word as its value).
      for (let k = 1; k < word.length; k++) {
        const name = shorts.get(word[k]!);

        if (!name) break;

        state.used.add(name);

        if (command.options[name]?.type === 'string') {
          takeValue(name, k + 1 < word.length ? word.slice(k + 1) : undefined);
          break;
        }
      }

      continue;
    }

    if (optional && bare[optional]?.next?.test(word)) {
      state.values[optional] = word;
      continue;
    }

    state.positionals.push(word);
  }

  return state;
}

const commandCandidates = (cur: string): Candidate[] =>
  HEADERS.filter((h) => !h.hidden).flatMap((h) => [
    { value: h.name, description: h.summary },
    // Aliases only once something is typed, so an empty word lists each command once.
    ...(cur ? h.aliases.map((a) => ({ value: a, description: `${h.summary} (${h.name})` })) : []),
  ]);

/** How long completion waits for the project's config to load before giving up. */
export const CONFIG_DEADLINE_MS = 1000;

/** Thrown when the config takes longer than {@link CONFIG_DEADLINE_MS}: completion reports an error. */
export class ConfigTimeoutError extends Error {
  override name = 'ConfigTimeoutError';
}

/**
 * Project names from the config, read as the commands read it (a `bunavel.config.ts` runs); none
 * when it doesn't load. A config that hangs would hang the shell on every Tab, so its load races
 * a deadline.
 */
async function projectCandidates(
  cwd: string,
  configFile: string | undefined,
  appsOnly: boolean,
): Promise<Candidate[]> {
  const { loadConfig } = await import('../config/load-config');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ConfigTimeoutError()), CONFIG_DEADLINE_MS);
  });

  try {
    const { config } = await Promise.race([loadConfig(cwd, configFile, { quiet: true }), deadline]);

    return Object.entries(config.projects ?? {})
      .filter(([, p]) => !appsOnly || p.type === 'app')
      .map(([name, p]) => ({ value: name, description: `${p.type} in ${p.root}` }));
  } catch (error) {
    if (error instanceof ConfigTimeoutError) throw error;

    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Candidates for a value or positional of the given kind. */
async function completeKind(
  kind: CompletionKind | undefined,
  cur: string,
  state: LineState,
  cwd: string,
): Promise<Completion> {
  const done = (candidates: Candidate[]): Completion => ({
    candidates: filterPrefix(candidates, cur),
    directive: Directive.NoFileComp,
  });

  if (Array.isArray(kind)) return done(kind.map((value: string) => ({ value })));

  switch (kind) {
    case 'file':
      return { candidates: [], directive: Directive.Default };
    case 'dir':
      return { candidates: [], directive: Directive.FilterDirs };
    case 'command':
      return done(commandCandidates(cur));
    case 'shell':
      return done(SHELLS.map((value) => ({ value })));
    case 'project':
    case 'app':
      return done(await projectCandidates(cwd, state.values.config, kind === 'app'));

    case 'schematic': {
      const { SCHEMATICS } = await import('../schematics');

      return done(
        SCHEMATICS.flatMap((s) => [
          { value: s.name, description: s.description },
          ...(cur
            ? s.aliases.map((a) => ({ value: a, description: `${s.description} (${s.name})` }))
            : []),
        ]),
      );
    }

    default:
      return done([]);
  }
}

/** The options still worth offering: not given yet (unless repeatable), not hidden. */
function optionCandidates(command: Command, used: Set<string>): Candidate[] {
  const out: Candidate[] = [];

  for (const [name, spec] of Object.entries(command.options)) {
    if (spec.hidden || (used.has(name) && !spec.multiple)) continue;

    out.push({ value: `--${name}`, description: spec.description });

    if (spec.negatable) out.push({ value: `--no-${name}`, description: `Turn off --${name}` });
  }

  if (!used.has('help')) out.push({ value: '--help', description: 'Show help for this command' });

  return out;
}

/** The completion for `bunavel <words...>`, the last word being the one under the cursor. */
export async function complete(words: string[], cwd: string): Promise<Completion> {
  const cur = words.at(-1) ?? '';
  const before = words.slice(0, -1);
  const noFiles = (candidates: Candidate[]): Completion => ({
    candidates: filterPrefix(candidates, cur),
    directive: Directive.NoFileComp,
  });

  if (before.length === 0) {
    if (cur.startsWith('-')) {
      return noFiles(
        Object.entries(ROOT_OPTIONS).map(([name, o]) => ({
          value: `--${name}`,
          description: o.description,
        })),
      );
    }

    return noFiles(commandCandidates(cur));
  }

  const header = findHeader(before[0]!);

  if (!header || header.hidden) return noFiles([]);

  const command = await loadCommand(header);
  const state = scan(command, before.slice(1));

  // After `--` the words are the app's: let the shell complete file names.
  if (state.dashdash) return { candidates: [], directive: Directive.Default };

  const valueKind = (name: string) =>
    command.options[name]?.choices ?? command.options[name]?.complete;

  if (state.pending) return completeKind(valueKind(state.pending), cur, state, cwd);

  if (cur.startsWith('--') && cur.includes('=')) {
    // `--sourcemap=ex`: complete the value, keeping the `--name=` prefix.
    const prefix = cur.slice(0, cur.indexOf('=') + 1);
    const result = await completeKind(
      valueKind(prefix.slice(2, -1)),
      cur.slice(prefix.length),
      state,
      cwd,
    );
    const candidates = result.candidates.map((c) => ({ ...c, value: prefix + c.value }));

    return { candidates, directive: result.directive };
  }

  if (cur.startsWith('-')) return noFiles(optionCandidates(command, state.used));

  const args = command.arguments ?? [];
  const last = args.at(-1);
  const arg = args[state.positionals.length] ?? (last?.variadic ? last : undefined);
  const result = await completeKind(arg?.complete, cur, state, cwd);

  if (state.optional) {
    // `--sourcemap <TAB>`: its optional value, or the next positional.
    const values = await completeKind(valueKind(state.optional), cur, state, cwd);

    return {
      candidates: [...values.candidates, ...result.candidates],
      directive: result.directive,
    };
  }

  return result;
}
