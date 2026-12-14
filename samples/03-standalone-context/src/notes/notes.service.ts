import { Injectable, inject } from 'bunavel';
import type { Note } from './interfaces/note.interface';
import { NotesStore } from './notes.store';

@Injectable()
export class NotesService {
  private readonly store = inject(NotesStore);

  add(text: string): Note {
    const id = Math.max(0, ...this.store.notes.map((note) => note.id)) + 1;
    const note = { id, text, done: false, createdAt: new Date().toISOString() };

    this.store.notes.push(note);
    this.store.markDirty();

    return note;
  }

  complete(id: number): Note | undefined {
    const note = this.store.notes.find((candidate) => candidate.id === id);

    if (note) {
      note.done = true;
      this.store.markDirty();
    }

    return note;
  }

  list(): Note[] {
    return this.store.notes;
  }

  stats() {
    const done = this.store.notes.filter((note) => note.done).length;

    return { total: this.store.notes.length, done, open: this.store.notes.length - done };
  }
}
