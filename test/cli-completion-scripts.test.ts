// The completion scripts parse in each shell found locally, and `completion --install`.
import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { detectShell, installTarget, SCRIPTS, SHELLS } from '../packages/cli/src/completion/shells';
import { BIN, runCli, tempDir } from './fixtures/cli-harness';

const { dir, cleanup } = tempDir('bunavel-complete-scripts-');

afterAll(cleanup);

/** A folder whose `bunavel` runs this checkout's CLI, for the shell scripts to call. */
const bin = join(dir, 'bin');

mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'bunavel'), `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`);
chmodSync(join(bin, 'bunavel'), 0o755);

describe('completion scripts', () => {
  test('completion prints the script for a shell, or the one in $SHELL', async () => {
    for (const shell of SHELLS) {
      const r = await runCli(['completion', shell], dir);

      expect(r.code).toBe(0);
      expect(r.out).toBe(SCRIPTS[shell]());
      expect(r.out).toContain('bunavel __complete');
    }

    expect(detectShell({ SHELL: '/bin/zsh' })).toBe('zsh');
    expect(detectShell({ SHELL: '/opt/homebrew/bin/fish' })).toBe('fish');
    expect(detectShell({ SHELL: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' })).toBe('powershell');
    expect(detectShell({ SHELL: '/bin/tcsh' })).toBeUndefined();
    expect(detectShell({})).toBeUndefined();
    const proc = Bun.spawnSync([process.execPath, BIN, 'completion'], {
      env: { ...process.env, SHELL: '/usr/local/bin/bash' },
    });

    expect(proc.stdout.toString()).toBe(SCRIPTS.bash() + '\n');
    const unknown = Bun.spawnSync([process.execPath, BIN, 'completion'], {
      env: { ...process.env, SHELL: '/bin/tcsh' },
    });

    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr.toString()).toContain("Couldn't tell your shell from $SHELL (/bin/tcsh)");
  });

  const syntax: [shell: keyof typeof SCRIPTS, exe: string, flag: string][] = [
    ['bash', 'bash', '-n'],
    ['zsh', 'zsh', '-n'],
    ['fish', 'fish', '--no-execute'],
  ];

  for (const [shell, exe, flag] of syntax) {
    test.skipIf(!Bun.which(exe))(`the ${shell} script parses (${exe} ${flag})`, () => {
      const file = join(dir, `script.${shell}`);

      writeFileSync(file, SCRIPTS[shell]());
      const proc = Bun.spawnSync([exe, flag, file]);

      expect(proc.stderr.toString()).toBe('');
      expect(proc.exitCode).toBe(0);
    });
  }

  test.skipIf(!Bun.which('pwsh'))('the PowerShell script parses', () => {
    const file = join(dir, 'script.ps1');

    writeFileSync(file, SCRIPTS.powershell());
    const check = `$e=$null; [System.Management.Automation.Language.Parser]::ParseFile('${file}', [ref]$null, [ref]$e) | Out-Null; if ($e.Count) { $e; exit 1 }`;

    expect(Bun.spawnSync(['pwsh', '-NoProfile', '-Command', check]).exitCode).toBe(0);
  });

  test.skipIf(!Bun.which('zsh'))(
    'the zsh script registers itself, loading compinit if needed',
    () => {
      const home = join(dir, 'zsh-home');

      mkdirSync(home, { recursive: true });
      writeFileSync(join(dir, 'script.zsh'), SCRIPTS.zsh());
      const proc = Bun.spawnSync(
        ['zsh', '-f', '-c', `source "${join(dir, 'script.zsh')}"; print -r -- $_comps[bunavel]`],
        { env: { ...process.env, HOME: home, ZDOTDIR: home } },
      );

      expect(proc.stdout.toString().trim()).toBe('_bunavel');
    },
  );
});

describe('completion --install', () => {
  const install = (home: string, shell: string, extra: Record<string, string> = {}) =>
    Bun.spawnSync([process.execPath, BIN, 'completion', shell, '--install'], {
      env: { ...process.env, HOME: home, ZDOTDIR: '', XDG_CONFIG_HOME: '', ...extra },
    });

  test('appends one guarded line, and only once', () => {
    const home = join(dir, 'home-zsh');

    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, '.zshrc'), 'export EDITOR=vim');
    const first = install(home, 'zsh');

    expect(first.exitCode).toBe(0);
    const { line } = installTarget('zsh', { HOME: home });

    expect(first.stdout.toString()).toContain(
      `Added completion for zsh to ${join(home, '.zshrc')}:`,
    );
    expect(first.stdout.toString()).toContain(`  ${line}`);
    const after = readFileSync(join(home, '.zshrc'), 'utf8');

    expect(after).toBe(`export EDITOR=vim\n\n# bunavel shell completion\n${line}\n`);
    const second = install(home, 'zsh');

    expect(second.exitCode).toBe(0);
    expect(second.stdout.toString()).toContain('already set up');
    expect(readFileSync(join(home, '.zshrc'), 'utf8')).toBe(after);
  });

  test("keeps CRLF line endings, and reports a file it can't write", () => {
    const home = join(dir, 'home-crlf');

    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, '.bashrc'), 'export A=1\r\n');
    expect(install(home, 'bash').exitCode).toBe(0);
    const { line } = installTarget('bash', { HOME: home });

    expect(readFileSync(join(home, '.bashrc'), 'utf8')).toBe(
      `export A=1\r\n\r\n# bunavel shell completion\r\n${line}\r\n`,
    );
    const blocked = join(dir, 'home-blocked');

    mkdirSync(join(blocked, '.zshrc'), { recursive: true });
    const r = install(blocked, 'zsh');

    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toStartWith(`Couldn't update ${join(blocked, '.zshrc')}:`);
    expect(r.stderr.toString()).not.toContain('    at ');
  });

  test('without HOME, the OS home folder is used', () => {
    const { file } = installTarget('bash', { PATH: '' });

    expect(file).toBe(join(homedir(), '.bashrc'));
  });

  test('picks the right file per shell, creating it and its folders', () => {
    const home = join(dir, 'home-all');

    mkdirSync(home, { recursive: true });

    for (const shell of SHELLS) expect(install(home, shell).exitCode).toBe(0);

    expect(readFileSync(join(home, '.bashrc'), 'utf8')).toContain(
      'if command -v bunavel >/dev/null 2>&1; then eval "$(bunavel completion bash)"; fi',
    );
    expect(readFileSync(join(home, '.zshrc'), 'utf8')).toContain('bunavel completion zsh');
    expect(readFileSync(join(home, '.config', 'fish', 'config.fish'), 'utf8')).toContain(
      'bunavel completion fish | source',
    );
    const profile = join(home, '.config', 'powershell', 'Microsoft.PowerShell_profile.ps1');

    if (process.platform !== 'win32')
      expect(readFileSync(profile, 'utf8')).toContain('bunavel completion powershell');

    // ZDOTDIR moves .zshrc.
    const zdot = join(dir, 'zdot');

    expect(install(home, 'zsh', { ZDOTDIR: zdot }).exitCode).toBe(0);
    expect(readFileSync(join(zdot, '.zshrc'), 'utf8')).toContain('bunavel completion zsh');
  });

  test.skipIf(!Bun.which('bash'))('the installed bash line loads the completion', () => {
    const home = join(dir, 'home-bash');

    mkdirSync(home, { recursive: true });
    expect(install(home, 'bash').exitCode).toBe(0);
    const proc = Bun.spawnSync(
      ['bash', '-c', `source "${join(home, '.bashrc')}"; complete -p bunavel`],
      {
        env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
      },
    );

    expect(proc.stdout.toString().trim()).toBe('complete -F _bunavel_completion bunavel');
    // Without bunavel on the PATH the rc file still ends with status 0.
    const missing = Bun.spawnSync(['bash', '-c', `source "${join(home, '.bashrc')}"`], {
      env: { HOME: home, PATH: '/usr/bin:/bin' },
    });

    expect(missing.exitCode).toBe(0);
  });
});
