import { Injectable, inject } from 'bunavel';
import { DatabaseService } from '../database/database.service';
import type { FileRecord, StoredFile } from './interfaces/stored-file.interface';

const COLUMNS = `id, owner_id AS ownerId, name, type, size, storage_key AS storageKey,
  created_at AS createdAt`;

/** File records in SQLite. Every read takes the owner, so one user never sees another's files. */
@Injectable()
export class FilesRepository {
  private readonly db = inject(DatabaseService).db;

  /** Records a file whose bytes are about to be written. It is listed once `markReady()` runs. */
  insert(file: FileRecord): void {
    this.db
      .query(
        `INSERT INTO files (id, owner_id, name, type, size, storage_key, created_at)
         VALUES ($id, $ownerId, $name, $type, $size, $storageKey, $createdAt)`,
      )
      .run({ ...file });
  }

  markReady(id: string): void {
    this.db.query('UPDATE files SET ready = 1 WHERE id = $id').run({ id });
  }

  listFor(ownerId: string): StoredFile[] {
    return this.db
      .query<StoredFile, { ownerId: string }>(
        `SELECT id, name, type, size, created_at AS createdAt FROM files
         WHERE owner_id = $ownerId AND ready = 1 ORDER BY created_at, id`,
      )
      .all({ ownerId });
  }

  /** The owner's file, or null: someone else's file looks exactly like a missing one. */
  findOwned(id: string, ownerId: string): FileRecord | null {
    return this.db
      .query<FileRecord, { id: string; ownerId: string }>(
        `SELECT ${COLUMNS} FROM files WHERE id = $id AND owner_id = $ownerId AND ready = 1`,
      )
      .get({ id, ownerId });
  }

  /** For download links, which carry a signed file id instead of a user. */
  findById(id: string): FileRecord | null {
    return this.db
      .query<FileRecord, { id: string }>(
        `SELECT ${COLUMNS} FROM files WHERE id = $id AND ready = 1`,
      )
      .get({ id });
  }

  delete(id: string): void {
    this.db.query('DELETE FROM files WHERE id = $id').run({ id });
  }

  /** Bytes the owner uses, counting uploads still in progress. */
  usedBy(ownerId: string): number {
    const row = this.db
      .query<{ used: number }, { ownerId: string }>(
        'SELECT COALESCE(SUM(size), 0) AS used FROM files WHERE owner_id = $ownerId',
      )
      .get({ ownerId });

    return row?.used ?? 0;
  }

  /**
   * Inserts the record if the file fits in the owner's quota; false when it doesn't. The check and
   * the insert run in one transaction, so two uploads can't both squeeze into the last bytes.
   */
  readonly reserve = this.db.transaction((file: FileRecord, quota: number): boolean => {
    if (this.usedBy(file.ownerId) + file.size > quota) return false;

    this.insert(file);

    return true;
  });

  /** Uploads that started before `before` and never finished, e.g. because the process died. */
  findStale(before: string): FileRecord[] {
    return this.db
      .query<FileRecord, { before: string }>(
        `SELECT ${COLUMNS} FROM files WHERE ready = 0 AND created_at < $before`,
      )
      .all({ before });
  }
}
