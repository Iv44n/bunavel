// The bash and zsh completion scripts: the bash function called with COMP_* set as bash
// would set them, and Tab typed into interactive /bin/bash and zsh on a pseudo-terminal.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCRIPTS } from '../packages/cli/src/completion/shells';
import { BIN, tempDir } from './fixtures/cli-harness';

const { dir, cleanup } = tempDir('bunavel-complete-bash-');

afterAll(cleanup);

const bin = join(dir, 'bin');
const proj = join(dir, 'proj');
const script = join(dir, 'bunavel.bash');
const BREAKS = ' \t\n"\'><=;|&(:';

beforeAll(() => {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'bunavel'), `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`);
  chmodSync(join(bin, 'bunavel'), 0o755);
  mkdirSync(join(proj, 'envs'), { recursive: true });
  mkdirSync(join(proj, 'my dir'), { recursive: true });
  writeFileSync(join(proj, 'env.local'), '');
  writeFileSync(join(proj, '$(touch pwned).env'), '');
  writeFileSync(join(proj, "i';touch pwned5;'.env"), '');
  mkdirSync(join(proj, "k';touch pwned9;'dir"), { recursive: true });
  writeFileSync(join(proj, 'bang!x.env'), '');
  writeFileSync(join(proj, '!!.env'), '');
  writeFileSync(join(proj, 'alpha.env'), '');
  writeFileSync(script, SCRIPTS.bash());
});

/** COMP_WORDS as bash builds them: quotes kept together, word-break characters split off. */
function compWords(line: string, breaks: string): string[] {
  const words: string[] = [];
  let word = '';
  let quote = '';

  const flush = () => {
    words.push(word);
    word = '';
  };

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;

    if (quote) {
      word += ch;

      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      word += ch;
      quote = ch;
    } else if (ch === '\\') word += ch + (line[++i] ?? '');
    else if (/\s/.test(ch)) {
      if (word) flush();
    } else if (breaks.includes(ch)) {
      if (word) flush();

      word = ch;
      flush();
    } else word += ch;
  }

  if (word || /\s$/.test(line) || words.length === 0) words.push(word);

  return words;
}

/**
 * Calls the completion function for `line` (cursor at the end) and returns COMPREPLY. `split`
 * is where COMP_WORDS breaks; bash 3.2 doesn't break at `=` or `:` though COMP_WORDBREAKS has them.
 */
function tab(
  line: string,
  { cwd = dir, breaks = BREAKS, split }: { cwd?: string; breaks?: string; split?: string } = {},
): string[] {
  split ??= breaks;
  const words = compWords(line, split);
  const driver = `
source ${JSON.stringify(script)}
compopt() { :; } # bash 4+ refuses compopt outside a real completion
COMP_WORDBREAKS=${JSON.stringify(breaks)}
COMP_LINE=${JSON.stringify(line)}
COMP_POINT=${line.length}
COMP_WORDS=(${words.map((w) => `'${w.replaceAll("'", "'\\''")}'`).join(' ')})
COMP_CWORD=${words.length - 1}
_bunavel_completion
printf '%s\\n' "\${COMPREPLY[@]}"`;
  const proc = Bun.spawnSync(['bash', '-c', driver], {
    cwd,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });

  expect(proc.stderr.toString()).toBe('');

  return proc.stdout.toString().split('\n').filter(Boolean);
}

describe.skipIf(!Bun.which('bash'))('bash completion function', () => {
  test('commands, schematics and options', () => {
    expect(tab('bunavel gen')).toEqual(['generate']);
    expect(tab('bunavel g con')).toEqual(['controller']);
    expect(tab('bunavel build --min')).toEqual(['--minify']);
    expect(tab('bunavel ')).toContain('completion');
  });

  test('a value after = drops the part readline keeps, whatever COMP_WORDBREAKS holds', () => {
    expect(tab('bunavel build --sourcemap=ext')).toEqual(['external']);
    expect(tab('bunavel build --sourcemap=')).toEqual(['none', 'linked', 'external', 'inline']);
    expect(tab('bunavel build --sourcemap ')).toEqual(['none', 'linked', 'external', 'inline']);
    const noEquals = BREAKS.replace('=', '');

    expect(tab('bunavel build --sourcemap=ext', { breaks: noEquals })).toEqual([
      '--sourcemap=external',
    ]);
    // Bash 3.2: one COMP_WORDS piece, but readline still replaces only the part after `=`.
    const bash32 = { split: BREAKS.replace('=', '').replace(':', ''), cwd: proj };

    expect(tab('bunavel build --sourcemap=ext', bash32)).toEqual(['external']);
    expect(tab('bunavel start --env-file=alp', bash32)).toEqual(['alpha.env']);
    // A quote after the `=` still sets the escaping.
    expect(tab('bunavel build --outdir="my', bash32)).toEqual(['my dir/']);
    expect(tab("bunavel start --env-file='i", bash32)).toEqual(["i'\\'';touch pwned5;'\\''.env"]);
  });

  test('quoted and escaped words still count as one word', () => {
    expect(tab('bunavel g service "my thing" --dry')).toEqual(['--dry-run']);
    expect(tab('bunavel g service my\\ thing --sk')).toEqual(['--skip-import']);
    expect(tab('bunavel "gen')).toEqual(['generate']);
  });

  test('file names are listed escaped by the script, folders with a slash', () => {
    const files = ['env.local', 'envs/'];
    // Listed in directory order, which differs between file systems.
    const listed = (line: string) => tab(line, { cwd: proj }).sort();

    expect(listed('bunavel start --env-file env')).toEqual(files);
    expect(listed('bunavel start --env-file=env')).toEqual(files);
    expect(listed('bunavel start -- e')).toEqual(files);
    expect(tab('bunavel start --env-file $', { cwd: proj })).toEqual([
      '\\$\\(touch\\ pwned\\).env',
    ]);
    expect(tab('bunavel start --env-file my', { cwd: proj })).toEqual(['my\\ dir/']);
    // A word opened with a quote gets the escaping that quote needs.
    expect(tab('bunavel start --env-file "$', { cwd: proj })).toEqual(['\\$(touch pwned).env']);
    expect(tab("bunavel start --env-file '$", { cwd: proj })).toEqual(['$(touch pwned).env']);
    expect(tab("bunavel start --env-file 'i", { cwd: proj })).toEqual([
      "i'\\'';touch pwned5;'\\''.env",
    ]);
    expect(tab("bunavel build --outdir 'k", { cwd: proj })).toEqual([
      "k'\\'';touch pwned9;'\\''dir/",
    ]);
    expect(tab('bunavel start --env-file "ban', { cwd: proj })).toEqual([`bang"'!'"x.env`]);
    expect(tab('bunavel start --env-file "!', { cwd: proj })).toEqual([`""'!'""'!'".env`]);
    expect(tab('bunavel build --outdir e', { cwd: proj })).toEqual(['envs/']);
    expect(tab('bunavel start --port ', { cwd: proj })).toEqual([]);
  });
});

/** Types `steps` into an interactive shell on a pseudo-terminal; returns the screen output. */
function interactive(argv: string[], steps: [string, number][], env: Record<string, string> = {}) {
  const spec = {
    argv,
    cwd: proj,
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, PS1: '$ ', TERM: 'dumb', ...env },
    steps,
  };
  const proc = Bun.spawnSync(['python3', join(import.meta.dir, 'fixtures', 'pty-run.py')], {
    stdin: new TextEncoder().encode(JSON.stringify(spec)),
  });

  expect(proc.exitCode).toBe(0);

  return (JSON.parse(proc.stdout.toString()) as string[]).join('');
}

const bash = (steps: [string, number][]) =>
  interactive(
    ['/bin/bash', '--norc', '--noprofile', '-i'],
    [[`source ${JSON.stringify(script)}\n`, 0.5], ...steps],
  );

const hasPty = Boolean(Bun.which('python3'));

describe.skipIf(!existsSync('/bin/bash') || !hasPty)('bash on a terminal', () => {
  test('a hostile file name is inserted escaped and never runs', () => {
    // `$` then Tab completes `$(touch pwned).env`; Ctrl-A, `true `, Enter runs the line harmlessly.
    const screen = bash([
      ['bunavel start --env-file $\t', 2],
      ['\x01true \n', 1.5],
    ]);

    expect(existsSync(join(proj, 'pwned'))).toBe(false);
    expect(screen).toContain('\\$\\(touch\\ pwned\\).env');
  }, 20_000);

  test('a folder name with a space is escaped and ends in /', () => {
    expect(bash([['bunavel start --env-file my\t', 2]])).toContain('my\\ dir/');
  }, 20_000);

  test("names with ' or ! inside a quoted word are escaped for that quote", () => {
    const run = (typed: string) =>
      bash([
        [typed, 2],
        ['\x01true \n', 1.5],
      ]);

    expect(run("bunavel start --env-file 'i\t")).toContain("'i'\\'';touch pwned5;'\\''.env'");
    expect(run("bunavel build --outdir 'k\t")).toContain("'k'\\'';touch pwned9;'\\''dir/");
    const bang = run('bunavel start --env-file "ban\t');

    expect(bang).toContain(`"bang"'!'"x.env"`);
    expect(bang).not.toContain('event not found');
    const leading = run('bunavel start --env-file "!\t');

    expect(leading).toContain(`""'!'""'!'".env"`);
    expect(leading).not.toContain('event not found');
    expect(existsSync(join(proj, 'pwned5'))).toBe(false);
    expect(existsSync(join(proj, 'pwned9'))).toBe(false);
  }, 30_000);

  test('a value after = (one COMP_WORDS piece on bash 3.2)', () => {
    const sourcemap = bash([['bunavel build --sourcemap=l\t', 2]]);

    expect(sourcemap).toContain('--sourcemap=linked');
    expect(sourcemap).not.toContain('--sourcemap=--sourcemap');
    expect(bash([['bunavel start --env-file=alp\t', 2]])).toContain('--env-file=alpha.env');
    // Quoted after the `=`: escaped for that quote.
    expect(bash([['bunavel build --outdir="my\t', 2]])).toContain('--outdir="my dir/');
    const run = (typed: string) =>
      bash([
        [typed, 2],
        ['\x01true \n', 1.5],
      ]);

    expect(run("bunavel start --env-file='i\t")).toContain(
      "--env-file='i'\\'';touch pwned5;'\\''.env'",
    );
    expect(run("bunavel build --outdir='k\t")).toContain("--outdir='k'\\'';touch pwned9;'\\''dir/");
    expect(existsSync(join(proj, 'pwned5'))).toBe(false);
    expect(existsSync(join(proj, 'pwned9'))).toBe(false);
  }, 30_000);
});

describe.skipIf(!Bun.which('zsh') || !hasPty)('zsh on a terminal', () => {
  const zdot = join(dir, 'zdot');

  beforeAll(() => {
    mkdirSync(zdot, { recursive: true });
    writeFileSync(
      join(zdot, '.zshrc'),
      `PS1='%% '\nautoload -Uz compinit; compinit -u\nsource ${JSON.stringify(join(dir, 'bunavel.zsh'))}\n`,
    );
    writeFileSync(join(dir, 'bunavel.zsh'), SCRIPTS.zsh());
  });
  const zsh = (line: string) =>
    interactive(['zsh', '-i'], [[`${line}\t`, 2]], { ZDOTDIR: zdot, HOME: zdot });

  test('commands, and paths after --option=', () => {
    expect(zsh('bunavel gen')).toContain('bunavel generate');
    expect(zsh('bunavel start --env-file=env.l')).toContain('--env-file=env.local');
    expect(zsh('bunavel build --outdir=en')).toContain('--outdir=envs/');
    // A bare `$` would complete parameters in zsh; an escaped one completes the file, escaped.
    expect(zsh('bunavel start --env-file \\$\\(to')).toContain('\\$\\(touch\\ pwned\\).env');
  }, 30_000);
});
