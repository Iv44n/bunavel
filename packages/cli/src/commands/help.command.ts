import { UsageError } from '../help/errors';
import { formatCommandHelp, formatRootHelp } from '../help/help.formatter';
import { didYouMean } from '../help/suggest';
import type { Command } from '../interfaces/command.interface';
import { log } from '../utils/logger';
import { cliVersion } from '../utils/version';
import {
  COMMAND_HEADERS,
  commandWords,
  findHeader,
  HEADERS,
  loadCommand,
} from './command.registry';

export const helpCommand: Command = {
  ...COMMAND_HEADERS.help,
  description: 'Show the help of a command, or the list of commands.',
  arguments: [{ name: 'command', description: 'Command to describe', complete: 'command' }],
  options: {},
  examples: [{ command: 'bunavel help generate', description: 'Options and schematics' }],
  async run({ positionals }) {
    const [name] = positionals;

    if (!name) {
      log.info(formatRootHelp([...HEADERS], cliVersion()));

      return 0;
    }

    const header = findHeader(name);

    if (!header) {
      throw new UsageError(
        `Unknown command "${name}".${didYouMean(name, commandWords())}`,
        'Run "bunavel --help" for the list of commands.',
      );
    }

    log.info(formatCommandHelp(await loadCommand(header)));

    return 0;
  },
};
