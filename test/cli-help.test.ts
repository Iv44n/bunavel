// Generated help, "did you mean" suggestions and usage errors of the CLI.
import { afterAll, describe, expect, test } from 'bun:test';
import { COMMAND_HEADERS, HEADERS } from '../packages/cli/src/commands/command.registry';
import { COMMANDS } from '../packages/cli/src/commands';
import { formatCommandHelp, usageLine } from '../packages/cli/src/help/help.formatter';
import { wrap } from '../packages/cli/src/help/help.layout';
import { editDistance, suggestSimilar } from '../packages/cli/src/help/suggest';
import type { CommandHeader } from '../packages/cli/src/interfaces/command.interface';
import { c, log, setSink, useColor } from '../packages/cli/src/utils/logger';
import { BIN, runCli, tempDir } from './fixtures/cli-harness';

const { dir, cleanup } = tempDir('bunavel-help-');

afterAll(cleanup);

const ANSI = new RegExp(String.raw`\u001b\[\d+m`);
const visible = COMMANDS.filter((cmd) => !cmd.hidden);

describe('help', () => {
  test('every command spreads its registry header, and every option is described', () => {
    for (const cmd of COMMANDS) {
      const header: CommandHeader = COMMAND_HEADERS[cmd.name as keyof typeof COMMAND_HEADERS];

      expect({ ...header, hidden: header.hidden ?? false }).toMatchObject({
        name: cmd.name,
        aliases: cmd.aliases,
        summary: cmd.summary,
        group: cmd.group,
        hidden: cmd.hidden ?? false,
      });

      for (const [name, spec] of Object.entries(cmd.options)) {
        expect(`${cmd.name} --${name}: ${spec.description}`).toMatch(/: \S.{8,}/);

        // A shown default must be one of the choices.
        if (spec.choices && spec.default !== undefined)
          expect(spec.choices).toContain(String(spec.default));
      }
    }

    expect(HEADERS.map((h) => h.name)).toEqual(COMMANDS.map((cmd) => cmd.name));
  });

  test('top-level help groups the commands and hides __complete', async () => {
    const r = await runCli(['--help'], dir);

    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^bunavel \d+\.\d+\.\d+: modular TypeScript apps on Bun/);
    expect(r.out).toContain('Usage: bunavel <command> [options]');
    const titles = r.out.split('\n').filter((l) => /^[A-Z]\w+:$/.test(l));

    expect(titles).toEqual(['Create:', 'Run:', 'Other:', 'Options:']);
    expect(r.out).toMatch(/Create:\n {2}new, n +Create a new standard-mode app\n {2}generate, g /);
    expect(r.out).toContain('  -v, --version  Print the CLI version');
    expect(r.out).not.toContain('__complete');
    expect((await runCli([], dir)).out).toBe(r.out);
    expect((await runCli(['help'], dir)).out).toBe(r.out);
  });

  test.each(visible.map((cmd) => [cmd.name, cmd] as const))(
    '%s --help: usage, arguments, every visible option, aliases, examples',
    async (name, cmd) => {
      const r = await runCli([name, '--help'], dir, { columns: 100 });

      expect(r.code).toBe(0);
      expect(r.out.split('\n')[0]).toBe(`Usage: ${usageLine(cmd)}`);

      for (const arg of cmd.arguments ?? []) expect(r.out).toContain(arg.description);

      for (const [option, spec] of Object.entries(cmd.options)) {
        const flag = spec.negatable ? `--[no-]${option}` : `--${option}`;

        if (spec.hidden) expect(r.out).not.toContain(`--${option}`);
        else expect(r.out).toContain(`${spec.short ? `-${spec.short}, ` : '    '}${flag}`);
      }

      expect(r.out).toContain('-h, --help');

      if (cmd.aliases.length) expect(r.out).toContain(`Aliases: ${cmd.aliases.join(', ')}`);

      for (const ex of cmd.examples ?? []) expect(r.out).toContain(`$ ${ex.command}`);

      // `help <command>` and every alias print the same.
      expect((await runCli(['help', name], dir, { columns: 100 })).out).toBe(r.out);

      for (const alias of cmd.aliases)
        expect((await runCli([alias, '-h'], dir, { columns: 100 })).out).toBe(r.out);
    },
  );

  test('options show value names, optional values, defaults, choices and repeatable', async () => {
    const build = (await runCli(['build', '--help'], dir, { columns: 200 })).out;

    expect(build).toMatch(
      /--sourcemap\[=<type>\] +Source maps; a bare --sourcemap means linked\. build\.sourcemap in the config sets the default \(choices: none, linked, external, inline; default: none\)/,
    );
    expect(build).toMatch(/-c, --config <file> +Config file/);
    const start = (await runCli(['start', '--help'], dir, { columns: 200 })).out;

    expect(start).toContain('-d, --debug[=<host:port>]');
    expect(start).toMatch(/--env-file <file> +.*\(repeatable\)/);
    expect(start).toMatch(/--\[no-\]clear-screen +.*\(default: true\)/);
    expect(start).toContain('Usage: bunavel start [project] [options] [-- app args]');
    const fresh = (await runCli(['new', '--help'], dir, { columns: 200 })).out;

    expect(fresh).toContain('(choices: bun, npm, pnpm, yarn; default: bun)');
  });

  test('generate --help lists every schematic with its aliases', async () => {
    const { SCHEMATICS } = await import('../packages/cli/src/schematics');
    const r = await runCli(['generate', '--help'], dir, { columns: 120 });

    expect(r.out).toContain('Schematics:');

    for (const s of SCHEMATICS) {
      const term = s.aliases.length ? `${s.name} (${s.aliases.join(', ')})` : s.name;

      expect(r.out).toMatch(new RegExp(`\\n {2}${term.replace(/[()]/g, '\\$&')} +\\S`));
    }

    // With no schematic, generate prints its help and fails.
    const bare = await runCli(['generate'], dir, { columns: 120 });

    expect([bare.code, bare.out]).toEqual([1, r.out]);
  });

  test('wraps to the terminal width and aligns the descriptions', async () => {
    for (const columns of [40, 60, 80]) {
      for (const cmd of visible) {
        const out = (await runCli([cmd.name, '--help'], dir, { columns })).out;
        const long = out.split('\n').filter((l) => l.length > columns);

        // Only a single word longer than the column (a path, a flag) may overflow.
        for (const line of long) expect(line.trim()).not.toContain(' ');
      }
    }

    const narrow = (await runCli(['start', '--help'], dir, { columns: 60 })).out.split('\n');
    const watch = narrow.findIndex((l) => l.includes('--watch'));
    // A wrapped description continues at the description column.
    const column = narrow[watch]!.indexOf('Restart');

    expect(narrow[watch + 1]!.slice(0, column).trim()).toBe('');
    expect(narrow[watch + 1]!.length).toBeGreaterThan(column);
    // Too narrow for two columns: descriptions go under their terms.
    const stacked = (await runCli(['build', '--help'], dir, { columns: 40 })).out;

    expect(stacked).toMatch(/\n {2}-c, --config <file>\n {6}Config file/);
  });

  test('wrap() breaks at spaces and keeps long words whole', () => {
    expect(wrap('a bb ccc dddd', 6)).toEqual(['a bb', 'ccc', 'dddd']);
    expect(wrap('averyveryverylongword x', 5)).toEqual(['averyveryverylongword', 'x']);
    expect(wrap('one\ntwo', 80)).toEqual(['one', 'two']);
  });

  test('colours go through the logger: on with a colour sink, off for NO_COLOR and pipes', async () => {
    const coloured = await runCli(['build', '--help'], dir, { color: true });

    expect(coloured.out).toContain('\x1b[1mUsage:\x1b[0m');
    expect(coloured.out).toContain('\x1b[36m-c, --config <file>\x1b[0m');
    expect((await runCli(['build', '--help'], dir)).out).not.toMatch(ANSI);
    expect(useColor(true, {})).toBe(true);
    expect(useColor(true, { NO_COLOR: '1' })).toBe(false);
    expect(useColor(false, {})).toBe(false);
    expect(useColor(true, { TERM: 'dumb' })).toBe(false);
    expect(useColor(false, { FORCE_COLOR: '1' })).toBe(true);
    expect(useColor(true, { FORCE_COLOR: '0' })).toBe(false);
    expect(useColor(true, { FORCE_COLOR: '' })).toBe(true);
    // stderr decides for itself: piped stderr stays plain under a colour terminal.
    const err: string[] = [];
    const restore = setSink({
      out: () => {},
      err: (t) => err.push(t),
      color: true,
      errColor: false,
    });

    try {
      log.error('plain');
      expect(c.red('x')).toContain('\x1b[31m');
    } finally {
      restore();
    }

    expect(err).toEqual(['plain']);
    const proc = Bun.spawnSync([process.execPath, BIN, 'generate', '--help'], {
      env: { ...process.env, NO_COLOR: '1' },
    });

    expect(proc.stdout.toString()).toContain('Schematics:');
    expect(proc.stdout.toString()).not.toMatch(ANSI);
  });

  test('formatCommandHelp renders extra help text before and after', () => {
    const text = formatCommandHelp(
      {
        ...COMMAND_HEADERS.info,
        options: {},
        helpText: { before: 'BEFORE', after: 'AFTER' },
        run: async () => 0,
      },
      80,
    );

    expect(text.startsWith('BEFORE\n\nUsage: bunavel info')).toBe(true);
    expect(text.endsWith('\n\nAFTER')).toBe(true);
  });
});

describe('suggestions', () => {
  test('edit distance counts an adjacent swap as one edit', () => {
    expect(editDistance('biuld', 'build')).toBe(1);
    expect(editDistance('genrate', 'generate')).toBe(1);
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('kitten', 'sitting')).toBe(3);
  });

  test('commander-style thresholds: close input only, ties sorted, one-letter names never', () => {
    expect(suggestSimilar('genrate', ['generate', 'g', 'new'])).toEqual(['generate']);
    expect(suggestSimilar('bsh', ['bash', 'zsh', 'fish'])).toEqual(['bash', 'zsh']);
    expect(suggestSimilar('xyzzy', ['generate', 'build', 'start'])).toEqual([]);
    expect(suggestSimilar('h', ['g', 'i', 'n'])).toEqual([]);
    expect(suggestSimilar('--watc', ['--watch', '--hot'])).toEqual(['--watch']);
    expect(suggestSimilar('provder', ['service', 'provider', 's'])).toEqual(['provider']);
  });

  test('short words need closer matches; a unique prefix suggests its candidate', () => {
    expect(suggestSimilar('test', ['task', 'res', 'resource'])).toEqual([]);
    expect(suggestSimilar('init', ['info', 'i', 'new'])).toEqual([]);
    expect(suggestSimilar('model', ['module', 'mo'])).toEqual([]);
    expect(suggestSimilar('mdule', ['module', 'mo'])).toEqual(['module']);
    expect(suggestSimilar('--dry', ['--dry-run', '--path'])).toEqual(['--dry-run']);
    expect(suggestSimilar('--s', ['--spec', '--scope'])).toEqual([]);
  });

  test('unknown command', async () => {
    const r = await runCli(['genrate', 'service', 'x'], dir);

    expect(r.code).toBe(1);
    expect(r.err).toBe(
      'Unknown command "genrate". Did you mean "generate"?\nRun "bunavel --help" for the list of commands.',
    );
    expect((await runCli(['biuld'], dir)).err).toContain('Did you mean "build"?');
    expect((await runCli(['infoo'], dir)).err).toContain('Did you mean "info"?');
    const far = await runCli(['deploy'], dir);

    expect([far.code, far.err.split('\n')[0]]).toEqual([1, 'Unknown command "deploy".']);
    expect((await runCli(['help', 'genrate'], dir)).err).toContain(
      'Unknown command "genrate". Did you mean "generate"?',
    );
    expect((await runCli(['--verison'], dir)).err).toContain(
      'Unknown option --verison. Did you mean --version?',
    );
  });

  test('unknown flag: parseArgs strict errors become suggestions from the command', async () => {
    const r = await runCli(['start', '--watc'], dir);

    expect(r.code).toBe(1);
    expect(r.err).toBe(
      [
        'Unknown option --watc. Did you mean --watch?',
        'Usage: bunavel start [project] [options] [-- app args]',
        'Run "bunavel start --help" for all options.',
      ].join('\n'),
    );
    expect((await runCli(['g', 's', 'x', '--dry-rn'], dir)).err).toContain(
      'Did you mean --dry-run?',
    );
    expect((await runCli(['g', 's', 'x', '--no-spc'], dir)).err).toContain(
      'Unknown option --no-spc. Did you mean --no-spec?',
    );
    // A single-dash word whose letters aren't all short flags is matched as a long option.
    expect((await runCli(['start', '-watc'], dir)).err).toContain(
      'Unknown option -watc. Did you mean --watch?',
    );
    expect((await runCli(['build', '--sourcemapp=linked'], dir)).err).toContain(
      'Did you mean --sourcemap?',
    );
    // Hidden options are accepted but never suggested.
    expect((await runCli(['g', 's', 'x', '--prefx', '@a'], dir)).err).not.toContain('--prefix');
    const far = await runCli(['start', '--completely-different'], dir);

    expect(far.err.split('\n')[0]).toBe('Unknown option --completely-different.');
    expect((await runCli(['start', '-x'], dir)).err.split('\n')[0]).toBe('Unknown option -x.');
  });

  test('a parseArgs message without a flag name is shown as is', async () => {
    const { parseErrorMessage } = await import('../packages/cli/src/help/errors');
    const error = Object.assign(new Error('Unknown option, oddly worded'), {
      code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION',
    });

    expect(parseErrorMessage(error, COMMANDS[0]!, [])).toBe('Unknown option, oddly worded');
    expect((await runCli(['g', 's', 'x', '--dry'], dir)).err).toContain(
      'Unknown option --dry. Did you mean --dry-run?',
    );
  });

  test('missing and unexpected values', async () => {
    expect((await runCli(['start', '--port'], dir)).err).toContain(
      'Option --port needs a value: --port <n>.',
    );
    expect((await runCli(['start', '--hot=1'], dir)).err).toContain(
      "Option --hot doesn't take a value.",
    );
  });

  test('unknown schematic', async () => {
    const r = await runCli(['g', 'contoller', 'cats'], dir);

    expect(r.code).toBe(1);
    expect(r.err).toBe(
      'Unknown schematic "contoller". Did you mean "controller"?\n' +
        'Run "bunavel generate --help" for the list of schematics.',
    );
    expect((await runCli(['g', 'provder', 'x'], dir)).err).toContain('Did you mean "provider"?');
    expect((await runCli(['g', 'widget', 'x'], dir)).err).not.toContain('Did you mean');
  });

  test('invalid choices', async () => {
    const r = await runCli(['build', '--sourcemap=extrnal'], dir);

    expect(r.code).toBe(1);
    expect(r.err.split('\n')[0]).toBe(
      '--sourcemap must be one of none, linked, external, inline (got "extrnal"). Did you mean "external"?',
    );
    expect(r.err).toContain('Run "bunavel build --help" for all options.');
    expect((await runCli(['new', 'x', '-p', 'pnmp'], dir)).err).toContain(
      '(got "pnmp"). Did you mean "pnpm"?',
    );
    expect((await runCli(['new', 'x', '-p', 'deno'], dir)).err.split('\n')[0]).toBe(
      '--package-manager must be one of bun, npm, pnpm, yarn (got "deno").',
    );
    expect((await runCli(['completion', 'bsh'], dir)).err).toContain(
      'Unknown shell "bsh". Did you mean one of "bash", "zsh"?',
    );
    // --help wins over a bad value.
    expect((await runCli(['build', '--sourcemap=nope', '--help'], dir)).code).toBe(0);
  });
});
