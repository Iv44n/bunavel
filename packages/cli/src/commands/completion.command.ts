import { installCompletion } from '../completion/install';
import { detectShell, SCRIPTS, type Shell, SHELLS } from '../completion/shells';
import { usageHint, UsageError } from '../help/errors';
import { didYouMean } from '../help/suggest';
import type { Command } from '../interfaces/command.interface';
import { c, log } from '../utils/logger';
import { COMMAND_HEADERS } from './command.registry';

export const completionCommand: Command = {
  ...COMMAND_HEADERS.completion,
  description:
    'Print the completion script for a shell (from $SHELL when not given), or add a line that ' +
    'loads it to your shell startup file with --install. The script asks bunavel for candidates ' +
    'as you type, so completion always matches the installed version and your project.',
  arguments: [
    {
      name: 'shell',
      description: `${SHELLS.join(', ')} (default: from $SHELL)`,
      complete: 'shell',
    },
  ],
  options: {
    install: {
      type: 'boolean',
      description: 'Append a line that loads the script to the shell startup file (once)',
    },
  },
  examples: [
    { command: 'bunavel completion --install', description: 'Set it up for your shell' },
    {
      command: 'bunavel completion zsh > "${fpath[1]}/_bunavel"',
      description: 'Or save the zsh script on $fpath yourself',
    },
    {
      command: 'bunavel completion fish > ~/.config/fish/completions/bunavel.fish',
      description: 'Or save the fish script where fish autoloads it',
    },
  ],
  async run({ positionals, values }) {
    const [given, extra] = positionals;

    if (extra !== undefined)
      throw new UsageError(`Unexpected argument "${extra}".`, usageHint(completionCommand));

    if (given !== undefined && !(SHELLS as readonly string[]).includes(given)) {
      throw new UsageError(
        `Unknown shell "${given}".${didYouMean(given, SHELLS)} Shells: ${SHELLS.join(', ')}.`,
        usageHint(completionCommand),
      );
    }

    const shell = (given as Shell | undefined) ?? detectShell();

    if (!shell) {
      throw new UsageError(
        `Couldn't tell your shell from $SHELL (${process.env.SHELL || 'not set'}). ` +
          `Name it: bunavel completion <${SHELLS.join('|')}>`,
      );
    }

    if (!values.install) {
      log.info(SCRIPTS[shell]());

      return 0;
    }

    const { file, line, added } = await installCompletion(shell);

    if (!file) {
      log.info(
        `Couldn't find your PowerShell profile (no pwsh or powershell to ask). Add this line ` +
          `to the file $PROFILE names:\n  ${line}`,
      );

      return 0;
    }

    if (!added) {
      log.info(`Completion for ${shell} is already set up in ${file}:\n  ${line}`);

      return 0;
    }

    log.success(`Added completion for ${shell} to ${file}:`);
    log.info(`  ${line}`);
    log.info(c.dim(`Open a new shell, or run: ${reloadCommand(shell, file)}`));

    return 0;
  },
};

const reloadCommand = (shell: Shell, file: string) =>
  shell === 'powershell' ? `. "${file}"` : `source "${file}"`;
