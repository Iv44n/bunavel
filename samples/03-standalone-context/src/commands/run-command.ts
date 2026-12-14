import type { StandaloneApplicationContext } from 'bunavel';
import { NotesService } from '../notes/notes.service';

export const USAGE = 'usage: bun src/main.ts <add <text> | done <id> | list | stats>';

/** Runs one CLI command against a booted context and returns what to print. */
export function runCommand(
  ctx: StandaloneApplicationContext,
  [command, ...args]: string[],
): string {
  const notes = ctx.get(NotesService);

  switch (command) {
    case 'add': {
      const text = args.join(' ').trim();

      if (!text) throw new Error('add needs some text');

      const note = notes.add(text);

      return `added #${note.id}: ${note.text}`;
    }

    case 'done': {
      const id = Number(args[0]);

      if (!Number.isInteger(id) || id < 1) throw new Error(`done needs a note id\n${USAGE}`);

      const note = notes.complete(id);

      if (!note) throw new Error(`no note #${id}`);

      return `completed #${note.id}`;
    }

    case 'list':
      return (
        notes
          .list()
          .map((note) => `${note.done ? '[x]' : '[ ]'} #${note.id} ${note.text}`)
          .join('\n') || '(no notes)'
      );

    case 'stats': {
      const { total, done, open } = notes.stats();

      return `${total} notes, ${done} done, ${open} open`;
    }

    default:
      throw new Error(USAGE);
  }
}
