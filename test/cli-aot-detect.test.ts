/**
 * `bunSupportsAot` reads `bun build --help`: plain, coloured (FORCE_COLOR in CI and Laravel
 * Cloud's build), and a binary that colours unless told not to.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildHelp, bunSupportsAot, helpListsAot } from '../packages/cli/src/utils/aot-detect';
import { tempDir } from './fixtures/cli-harness';

// The head of Bun 1.4.5's `bun build --help`, captured plain and with FORCE_COLOR=1.
const PLAIN_HEAD =
  'Usage:\n  Transpile and bundle one or more files.\n  bun build [flags] <entrypoint>\n\nFlags:\n' +
  '      --production                                Set NODE_ENV=production and enable minification\n' +
  '      --compile                                   Generate a standalone Bun executable containing your bundled code. Implies --production\n';
const COLOR_HEAD =
  '\x1b[1mUsage\x1b[0m:\n  Transpile and bundle one or more files.\n' +
  '  \x1b[1m\x1b[32mbun build\x1b[0m \x1b[36m[flags]\x1b[0m \x1b[34m<entrypoint>\x1b[0m\n\n\x1b[1mFlags:\x1b[0m\n' +
  '      \x1b[36m--production\x1b[0m                                Set NODE_ENV=production and enable minification\n' +
  '      \x1b[36m--compile\x1b[0m                                   Generate a standalone Bun executable containing your bundled code. Implies --production\n';

// The lines a Bun with the compiler adds, in the same layout.
const PLAIN_AOT =
  '      --aot                                       Compile to machine code ahead of time (requires --compile)\n' +
  '      --aot-harden=<val>                          With --aot: proof-checks, ignore-told-ranges\n';
const COLOR_AOT =
  '      \x1b[36m--aot\x1b[0m                                       Compile to machine code ahead of time (requires --compile)\n' +
  '      \x1b[36m--aot-harden\x1b[0m\x1b[2m\x1b[36m=<val>\x1b[0m                          With --aot: proof-checks, ignore-told-ranges\n';

const help =
  (stdout: string, exitCode = 0) =>
  () => ({ exitCode, stdout });

describe('helpListsAot', () => {
  test('finds --aot in plain and coloured help', () => {
    expect(helpListsAot(PLAIN_HEAD + PLAIN_AOT)).toBe(true);
    expect(helpListsAot(COLOR_HEAD + COLOR_AOT)).toBe(true);
  });

  test('a Bun without the compiler: no --aot line, plain or coloured', () => {
    expect(helpListsAot(PLAIN_HEAD)).toBe(false);
    expect(helpListsAot(COLOR_HEAD)).toBe(false);
  });

  test('a short alias before the flag, laid out as Bun prints `-e, --external`', () => {
    // Captured with FORCE_COLOR=1: `  \x1b[36m-e\x1b[0m, \x1b[36m--external\x1b[0m...`.
    const plain = '  -a, --aot                                       Compile ahead of time\n';
    const color =
      '  \x1b[36m-a\x1b[0m, \x1b[36m--aot\x1b[0m                                       Compile ahead of time\n';

    expect(helpListsAot(PLAIN_HEAD + plain)).toBe(true);
    expect(helpListsAot(COLOR_HEAD + color)).toBe(true);
    expect(helpListsAot('  -a, --aot-harden=<val>   With --aot\n')).toBe(false);
  });

  test('only a line that starts with the flag counts', () => {
    // A longer flag, or --aot named in another flag's description.
    const harden = PLAIN_AOT.split('\n')[1]!;

    expect(helpListsAot(PLAIN_HEAD + harden + '\n')).toBe(false);
    expect(helpListsAot(COLOR_HEAD + COLOR_AOT.split('\n')[1]! + '\n')).toBe(false);
    expect(helpListsAot('      --compile   Executable; see --aot for machine code\n')).toBe(false);
  });
});

describe('bunSupportsAot with the help passed in', () => {
  test('reads coloured help, and a failed run is no', () => {
    expect(bunSupportsAot('/x/bun', help(COLOR_HEAD + COLOR_AOT))).toBe(true);
    expect(bunSupportsAot('/x/bun', help(PLAIN_HEAD + PLAIN_AOT))).toBe(true);
    expect(bunSupportsAot('/x/bun', help(COLOR_HEAD))).toBe(false);
    expect(bunSupportsAot('/x/bun', help(PLAIN_HEAD + PLAIN_AOT, 1))).toBe(false);
    expect(
      bunSupportsAot('/x/bun', () => {
        throw new Error('ENOENT');
      }),
    ).toBe(false);
  });
});

describe('buildHelp', () => {
  const { dir: root, cleanup } = tempDir('aot-detect');
  const saved = process.env.FORCE_COLOR;

  afterAll(() => {
    if (saved === undefined) delete process.env.FORCE_COLOR;
    else process.env.FORCE_COLOR = saved;

    cleanup();
  });

  test.skipIf(process.platform === 'win32')(
    'asks without colour even under FORCE_COLOR, and keeps the rest of the environment',
    () => {
      // A stand-in Bun that lists --aot only when told not to colour, and the caller's env is kept.
      const bun = join(root, 'bun');

      writeFileSync(
        bun,
        '#!/bin/sh\n' +
          'if [ "$NO_COLOR" = 1 ] && [ "$FORCE_COLOR" = 0 ] && [ "$AOT_DETECT_KEPT" = yes ]; then\n' +
          "  printf '      --aot   Compile ahead of time\\n'\n" +
          'else\n' +
          "  printf '      \\033[36m--aot-harden\\033[0m   With --aot\\n'\n" +
          'fi\n',
        { mode: 0o755 },
      );
      process.env.FORCE_COLOR = '1';
      process.env.AOT_DETECT_KEPT = 'yes';

      try {
        expect(buildHelp(bun)).toEqual({
          exitCode: 0,
          stdout: '      --aot   Compile ahead of time\n',
        });
        expect(bunSupportsAot(bun)).toBe(true);
      } finally {
        delete process.env.AOT_DETECT_KEPT;
      }
    },
  );

  test('the running Bun answers the same with FORCE_COLOR set', () => {
    process.env.FORCE_COLOR = '1';

    expect(buildHelp(process.execPath).stdout).not.toContain('\x1b[');
    expect(bunSupportsAot(process.execPath, buildHelp)).toBe(
      helpListsAot(Bun.spawnSync([process.execPath, 'build', '--help']).stdout.toString()),
    );
  });
});
