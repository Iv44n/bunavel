import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { CliError } from '../utils/logger';
import { bashScript } from './bash.completion';
import { fishScript } from './fish.completion';
import { powershellScript } from './powershell.completion';
import { zshScript } from './zsh.completion';

export const SHELLS = ['bash', 'zsh', 'fish', 'powershell'] as const;
export type Shell = (typeof SHELLS)[number];

export const SCRIPTS: Record<Shell, (bin?: string) => string> = {
  bash: bashScript,
  zsh: zshScript,
  fish: fishScript,
  powershell: powershellScript,
};

/** The shell named by `$SHELL` (`/bin/zsh` → zsh, `pwsh` → powershell), if it's one we support. */
export function detectShell(
  env: Record<string, string | undefined> = process.env,
): Shell | undefined {
  const name = (env.SHELL ?? '')
    .split(/[\\/]/)
    .pop()!
    .replace(/\.exe$/i, '')
    .toLowerCase();

  if (name === 'pwsh' || name === 'powershell') return 'powershell';

  return (SHELLS as readonly string[]).includes(name) ? (name as Shell) : undefined;
}

/** The lines `--install` adds: guarded, so a shell without `bunavel` on the PATH starts cleanly. */
export const INSTALL_LINES: Record<Shell, string> = {
  // eval, not `source <(...)`: process substitution can't be sourced in bash 3.2. The if form
  // leaves the rc file's exit status 0 when bunavel is missing.
  bash: 'if command -v bunavel >/dev/null 2>&1; then eval "$(bunavel completion bash)"; fi',
  zsh: 'if (( $+commands[bunavel] )); then eval "$(bunavel completion zsh)"; fi',
  fish: 'if type -q bunavel; bunavel completion fish | source; end',
  powershell:
    'if (Get-Command bunavel -ErrorAction SilentlyContinue) { bunavel completion powershell | Out-String | Invoke-Expression }',
};

type Env = Record<string, string | undefined>;

/** `$PROFILE.CurrentUserCurrentHost`, asked of PowerShell 7 or Windows PowerShell when installed. */
function askPowerShell(env: Env): string | undefined {
  for (const exe of ['pwsh', 'powershell']) {
    if (!Bun.which(exe, { PATH: env.PATH ?? '' })) continue;

    const proc = Bun.spawnSync(
      [exe, '-NoProfile', '-NonInteractive', '-Command', '$PROFILE.CurrentUserCurrentHost'],
      { env, timeout: 10_000 },
    );
    const file = proc.stdout.toString().trim();

    if (proc.exitCode === 0 && isAbsolute(file)) return file;
  }

  return undefined;
}

/**
 * Where `--install` writes for a shell, and the line it adds. `file` is undefined when it can't
 * be known (PowerShell's profile on Windows, with no PowerShell to ask): the caller prints the
 * line instead. Throws when there's no home folder.
 */
export function installTarget(
  shell: Shell,
  env: Env = process.env,
  platform: string = process.platform,
): { file: string | undefined; line: string } {
  const home = env.HOME || env.USERPROFILE || homedir();

  if (!home) throw new CliError("Can't find your home folder (HOME isn't set).");

  const line = INSTALL_LINES[shell];
  const config = env.XDG_CONFIG_HOME || join(home, '.config');

  switch (shell) {
    case 'bash':
      return { file: join(home, '.bashrc'), line };
    case 'zsh':
      return { file: join(env.ZDOTDIR || home, '.zshrc'), line };
    case 'fish':
      return { file: join(config, 'fish', 'config.fish'), line };

    case 'powershell': {
      const asked = askPowerShell(env);

      if (asked || platform === 'win32') return { file: asked, line };

      // PowerShell's default profile path on macOS and Linux.
      return { file: join(config, 'powershell', 'Microsoft.PowerShell_profile.ps1'), line };
    }
  }
}
