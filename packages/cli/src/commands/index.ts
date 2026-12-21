import type { Command } from '../interfaces/command.interface';
import { buildCommand } from './build.command';
import { completeCommand } from './complete.command';
import { completionCommand } from './completion.command';
import { generateCommand } from './generate.command';
import { helpCommand } from './help.command';
import { infoCommand } from './info.command';
import { newCommand } from './new.command';
import { outboxCommand } from './outbox.command';
import { replCommand } from './repl.command';
import { routesCommand } from './routes.command';
import { startCommand } from './start.command';

/** Every command, loaded (the CLI itself loads only the one it runs: see command.registry). */
export const COMMANDS: Command[] = [
  newCommand,
  generateCommand,
  routesCommand,
  startCommand,
  buildCommand,
  replCommand,
  outboxCommand,
  infoCommand,
  completionCommand,
  helpCommand,
  completeCommand,
];
