import { Injectable, inject } from 'bunavel';
import { z } from 'zod';
import { NotesService } from '../../notes/notes.service';
import { defineTool, type ChatTool } from './chat-tool';

/**
 * The tools the chat model may call. Each runs for the signed-in user only: the user id comes
 * from the request, never from the model's arguments.
 */
@Injectable()
export class NoteTools {
  private readonly notes = inject(NotesService);

  readonly all: readonly ChatTool[] = [
    defineTool(
      'search_notes',
      "Search the user's notes. Returns the best matches with an id, a title and a snippet.",
      z.object({ query: z.string().min(1).max(200) }),
      (userId, { query }) =>
        this.notes.search(userId, query).map(({ id, title, body }) => ({
          id,
          title,
          snippet: body.slice(0, 160),
        })),
    ),
    defineTool(
      'read_note',
      'Read one note in full, by the id search_notes returned.',
      z.object({ id: z.uuid() }),
      (userId, { id }) => {
        const note = this.notes.findOne(userId, id);

        if (!note) throw new Error(`No note with id ${id}`);

        return { id: note.id, title: note.title, body: note.body };
      },
    ),
    defineTool(
      'create_note',
      'Save a new note for the user.',
      z.object({ title: z.string().min(1).max(120), body: z.string().min(1).max(10_000) }),
      (userId, input) => {
        const { id, title } = this.notes.create(userId, input);

        return { id, title };
      },
    ),
  ];

  find(name: string): ChatTool | undefined {
    return this.all.find((tool) => tool.spec.name === name);
  }
}
