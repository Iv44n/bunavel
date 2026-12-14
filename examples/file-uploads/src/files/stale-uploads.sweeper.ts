import { Injectable, inject } from 'bunavel';
import { Storage } from 'bunavel/storage';
import { FilesRepository } from './files.repository';

/** An upload still unfinished after this long was cut off (the process stopped mid-write). */
const STALE_AFTER_MS = 60 * 60 * 1000;

/**
 * Frees the quota held by uploads that never finished. The service removes a failed upload's record
 * itself, but a crash or restart mid-write leaves a `ready = 0` record behind. This runs at startup.
 */
@Injectable()
export class StaleUploadsSweeper {
  private readonly files = inject(FilesRepository);
  private readonly storage = inject(Storage);

  async onApplicationBootstrap() {
    await this.sweep();
  }

  /**
   * Deletes stale uploads (their partial bytes too) and returns how many it removed. A file that
   * can't be deleted (the bucket is unreachable, say) is logged and kept for the next start, so the
   * sweep never stops the app from starting.
   */
  async sweep(now = Date.now()): Promise<number> {
    let removed = 0;

    try {
      for (const file of this.files.findStale(new Date(now - STALE_AFTER_MS).toISOString())) {
        try {
          await this.storage.delete(file.storageKey);
          this.files.delete(file.id);
          removed++;
        } catch (error) {
          console.error(`Could not remove unfinished upload ${file.id}; will retry`, error);
        }
      }
    } catch (error) {
      console.error('Could not look for unfinished uploads', error);
    }

    if (removed > 0) console.log(`Removed ${removed} unfinished uploads`);

    return removed;
  }
}
