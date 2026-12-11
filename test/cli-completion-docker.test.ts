// The fish, bash 5 and PowerShell completion scripts, run for real in Docker. Opt in with
// BUNAVEL_DOCKER_TESTS=1 (the images are built on first use and need network access).
import { describe, expect, test } from 'bun:test';
import { REPO } from './fixtures/cli-harness';

const enabled = process.env.BUNAVEL_DOCKER_TESTS === '1' && Boolean(Bun.which('docker'));
const DOCKERFILES = {
  'bunavel-cli-sh':
    'FROM oven/bun:alpine\nRUN apk add --no-cache fish bash bash-completion python3 >/dev/null\n',
  // PowerShell's images are amd64 (or 32-bit arm); bun comes from the matching image.
  'bunavel-cli-pwsh':
    'FROM --platform=linux/amd64 oven/bun:1-slim AS b\n' +
    'FROM --platform=linux/amd64 mcr.microsoft.com/powershell:7.5-ubuntu-24.04\n' +
    'COPY --from=b /usr/local/bin/bun /usr/local/bin/bun\n',
};

function image(name: keyof typeof DOCKERFILES): string {
  if (Bun.spawnSync(['docker', 'image', 'inspect', name]).exitCode !== 0) {
    const build = Bun.spawnSync(['docker', 'build', '-q', '-t', name, '-'], {
      stdin: new TextEncoder().encode(DOCKERFILES[name]),
    });

    if (build.exitCode !== 0) throw new Error(`docker build ${name}: ${build.stderr}`);
  }

  return name;
}

/** A `bunavel` that runs this checkout, and a folder of awkward file names, then `script`. */
const SETUP = `set -e
mkdir -p /tmp/bin /tmp/files/conf.d /tmp/files/src /tmp/files/my\\ dir
printf '#!/bin/sh\\nexec bun --no-env-file /w/packages/cli/src/bin.ts "$@"\\n' > /tmp/bin/bunavel
chmod +x /tmp/bin/bunavel
cd /tmp/files
touch prod.env 'my file.env' '$(touch pwned).env' '$(touch pwned2).env' 'semi;touch pwned3;.env' conf.d/x.env
touch "i';touch pwned5;'.env" 'bang!x.env' '!!.env' && mkdir "k';touch pwned9;'dir"
export PATH=/tmp/bin:$PATH
`;

function run(name: keyof typeof DOCKERFILES, command: string): string {
  const proc = Bun.spawnSync(
    [
      'docker',
      'run',
      '--rm',
      '-i',
      '-v',
      `${REPO}:/w:ro`,
      image(name),
      'sh',
      '-c',
      SETUP + command,
    ],
    { timeout: 240_000 },
  );
  const out = proc.stdout.toString() + proc.stderr.toString();

  if (proc.exitCode !== 0) throw new Error(`exit ${proc.exitCode}: ${out}`);

  return out;
}

describe.skipIf(!enabled)('fish', () => {
  test('commands, values after =, file names, and quiet without bunavel', () => {
    const out = run(
      'bunavel-cli-sh',
      `bunavel completion fish > /tmp/b.fish
fish -c '
source /tmp/b.fish
echo "[gen]"; complete -C "bunavel gen"
echo "[eq]"; complete -C "bunavel build --sourcemap=l"
echo "[file]"; complete -C "bunavel start --env-file pr"
echo "[port]"; complete -C "bunavel start --port "
set PATH /usr/bin /bin
echo "[nobin]"; complete -C "bunavel gen" 2>&1
echo "[end]"'
ls /tmp/files | grep -x pwned || true`,
    );
    const section = (name: string) => `\n${out.split(`[${name}]\n`)[1]!}`.split('\n[')[0]!.trim();

    expect(section('gen')).toStartWith('generate\t');
    expect(section('eq')).toContain('--sourcemap=linked');
    expect(section('file')).toContain('prod.env');
    expect(section('port').trim()).toBe('');
    expect(section('nobin').trim()).toBe('');
    expect(out).not.toMatch(/^pwned$/m);
  }, 300_000);
});

describe.skipIf(!enabled)('bash 5', () => {
  test('file names are escaped, values after = and folders complete', () => {
    const steps = (line: string, setup: string) =>
      JSON.stringify({
        argv: ['bash', '--norc', '--noprofile', '-i'],
        cwd: '/tmp/files',
        env: {
          PATH: '/tmp/bin:/usr/local/bin:/usr/bin:/bin',
          HOME: '/tmp',
          PS1: '$ ',
          TERM: 'dumb',
        },
        steps: [
          [`${setup}source /tmp/b.bash\n`, 1],
          [line, 3],
          ['\x01true \n', 1.5],
        ],
      });
    const cases = [
      'bunavel start --env-file $\t',
      'bunavel start --env-file=pr\t',
      'bunavel build --outdir sr\t',
      'bunavel start --env-file my\\ f\t',
      // Typing the `$` first: readline's own fallback would quote this as "$(touch pwned).env".
      'bunavel start --env-file $\t).\t',
      'bunavel start --env-file=$\t).\t',
      // A quote in a single-quoted word, and ! in a double-quoted one.
      "bunavel start --env-file 'i\t",
      "bunavel build --outdir 'k\t",
      'bunavel start --env-file "ban\t',
      'bunavel start --env-file "!\t',
      "bunavel start --env-file='i\t",
      'bunavel build --outdir="my\t',
    ];
    // Plain bash, and with bash-completion loaded, as most Linux shells have it.
    const setups = ['', 'source /usr/share/bash-completion/bash_completion; '];
    const script = setups
      .flatMap((setup) => cases.map((c) => steps(c, setup)))
      .map(
        (spec) => `echo '${spec.replaceAll("'", "'\\''")}' | python3 /w/test/fixtures/pty-run.py`,
      )
      .join('\n');
    const out = run('bunavel-cli-sh', `bunavel completion bash > /tmp/b.bash\n${script}\nls`);
    // pty-run prints one JSON line per case: the plain runs first, then bash-completion's.
    const runs = out.split('\n').filter((l) => l.startsWith('['));

    expect(runs).toHaveLength(cases.length * 2);
    const plain = runs.slice(0, cases.length).join('\n');
    const withPackage = runs.slice(cases.length).join('\n');

    for (const text of [
      '\\\\$\\\\(touch\\\\ pwned\\\\).env',
      '--env-file=prod.env',
      '--outdir src/',
      'my\\\\ file.env',
      `'i'\\\\'';touch pwned5;'\\\\''.env'`,
      `'k'\\\\'';touch pwned9;'\\\\''dir/`,
      `\\"bang\\"'!'\\"x.env\\"`,
      `\\"\\"'!'\\"\\"'!'\\".env\\"`,
      `--env-file='i'\\\\'';touch pwned5;'\\\\''.env'`,
      `--outdir=\\"my dir/`,
    ]) {
      expect(plain).toContain(text);
      expect(withPackage).toContain(text);
    }

    expect(out).not.toContain('event not found');
    expect(out).not.toMatch(/^pwned\d?$/m);
  }, 300_000);
});

describe.skipIf(!enabled)('PowerShell', () => {
  test('TabExpansion2: candidates, quoted paths, prefixes kept, no files where none belong', () => {
    const ps = `
$errs = $null; $null = [System.Management.Automation.Language.Parser]::ParseFile('/tmp/b.ps1', [ref]$null, [ref]$errs)
"parse errors: $($errs.Count)"
. /tmp/b.ps1
$errors = 0
function t($line) {
  "[$line]"
  $Error.Clear()
  (TabExpansion2 -inputScript $line -cursorColumn $line.Length).CompletionMatches |
    ForEach-Object { "  <$($_.CompletionText)>" }
  $script:errors += $Error.Count
}
t 'bunavel gen'
t 'bunavel start --env-file sem'
t 'bunavel start --env-file conf.d/'
t 'bunavel start --env-file=pr'
t 'bunavel build --outdir s'
t 'bunavel start --port '
t 'bunavel start --port 8'
t 'bunavel build --outdir nothing-here'
$env:PATH = '/usr/bin:/bin'
t 'bunavel ge'
"errors: $errors"
"pwned: $((Test-Path /tmp/files/pwned) -or (Test-Path /tmp/files/pwned3))"`;
    const out = run(
      'bunavel-cli-pwsh',
      `bunavel completion powershell > /tmp/b.ps1\ncat > /tmp/t.ps1 <<'EOF'\n${ps}\nEOF\npwsh -NoProfile -File /tmp/t.ps1`,
    );
    const matches = (line: string) =>
      out
        .split(`[${line}]\n`)[1]!
        .split('\n[')[0]!
        .split('\n')
        .filter((l) => l.startsWith('  <'))
        .map((l) => l.slice(3, -1));

    expect(out).toContain('parse errors: 0');
    expect(matches('bunavel gen')).toEqual(['generate']);
    expect(matches('bunavel start --env-file sem')).toEqual(["'./semi;touch pwned3;.env'"]);
    expect(matches('bunavel start --env-file conf.d/')).toEqual(['./conf.d/x.env']);
    expect(matches('bunavel start --env-file=pr')).toEqual(['--env-file=./prod.env']);
    expect(matches('bunavel build --outdir s')).toEqual(['./src']);
    // Where files don't belong: one result that leaves the line as typed.
    expect(matches('bunavel start --port ')).toEqual([' ']);
    expect(matches('bunavel start --port 8')).toEqual(['8']);
    expect(matches('bunavel build --outdir nothing-here')).toEqual(['nothing-here']);
    expect(out).toContain('errors: 0');
    expect(out).toContain('pwned: False');
  }, 600_000);
});
