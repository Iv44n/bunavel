import {
  Injectable,
  InjectionToken,
  inject,
  type OnApplicationShutdown,
  type OnModuleInit,
} from 'bunavel';
import type { Note } from './interfaces/note.interface';

export const NOTES_FILE = new InjectionToken<string>('NOTES_FILE');

/** Keeps notes in memory and persists them to a JSON file through the lifecycle hooks. */
@Injectable()
export class NotesStore implements OnModuleInit, OnApplicationShutdown {
  private readonly path = inject(NOTES_FILE);
  private dirty = false;
  notes: Note[] = [];

  async onModuleInit() {
    const file = Bun.file(this.path);

    this.notes = (await file.exists()) ? ((await file.json()) as Note[]) : [];
  }

  markDirty() {
    this.dirty = true;
  }

  // Runs on close(): `await using` at the end of the script, or SIGTERM/SIGINT with shutdown hooks.
  async onApplicationShutdown() {
    if (!this.dirty) return;

    await Bun.write(this.path, JSON.stringify(this.notes, null, 2));
    this.dirty = false;
  }
}
