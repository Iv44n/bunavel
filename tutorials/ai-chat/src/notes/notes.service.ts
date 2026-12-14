import { Injectable } from 'bunavel';
import type { CreateNoteDto } from './dto/note.dto';
import type { Note } from './interfaces/note.interface';

/** Lowercase words of three letters or more: what search matches on. */
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];

/**
 * The user's notes, in memory. Every method takes the owner's id, so one user can never read
 * or change another's notes, whether the call comes from a route or from a chat tool.
 */
@Injectable()
export class NotesService {
  private readonly notes = new Map<string, Note>();

  create(ownerId: string, input: CreateNoteDto): Note {
    const note = {
      id: crypto.randomUUID(),
      ownerId,
      ...input,
      createdAt: new Date().toISOString(),
    };

    this.notes.set(note.id, note);

    return note;
  }

  findAll(ownerId: string): Note[] {
    return [...this.notes.values()].filter((note) => note.ownerId === ownerId);
  }

  findOne(ownerId: string, id: string): Note | undefined {
    const note = this.notes.get(id);

    return note?.ownerId === ownerId ? note : undefined;
  }

  remove(ownerId: string, id: string): boolean {
    return this.findOne(ownerId, id) ? this.notes.delete(id) : false;
  }

  /** Notes ranked by how many of the query's words they contain; notes with none are left out. */
  search(ownerId: string, query: string, limit = 5): Note[] {
    const wanted = new Set(words(query));

    return this.findAll(ownerId)
      .map((note) => {
        const score = words(`${note.title} ${note.body}`).filter((w) => wanted.has(w)).length;

        return { note, score };
      })
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((hit) => hit.note);
  }
}
