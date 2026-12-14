import {
  HttpException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  inject,
} from 'bunavel';
import { Storage } from 'bunavel/storage';
import { Tokens } from '../auth/tokens.service';
import { APP_CONFIG } from '../config/config.constants';
import { FilesRepository } from './files.repository';
import type { FileRecord, StoredFile, Usage } from './interfaces/stored-file.interface';
import { displayName } from './utils/display-name.util';

const toStoredFile = ({ id, name, type, size, createdAt }: FileRecord): StoredFile => ({
  id,
  name,
  type,
  size,
  createdAt,
});

@Injectable()
export class FilesService {
  private readonly storage = inject(Storage);
  private readonly files = inject(FilesRepository);
  private readonly tokens = inject(Tokens);
  private readonly config = inject(APP_CONFIG);

  list(ownerId: string): StoredFile[] {
    return this.files.listFor(ownerId);
  }

  usage(ownerId: string): Usage {
    const used = this.files.usedBy(ownerId);
    const quota = this.config.quotaBytes;

    return { used, quota, remaining: Math.max(0, quota - used) };
  }

  /**
   * Stores an upload under a key the server picks (`users/<owner>/<id>`), never the client's
   * file name, after reserving its size against the owner's quota.
   */
  async upload(ownerId: string, file: File): Promise<StoredFile> {
    const id = Bun.randomUUIDv7();
    const record: FileRecord = {
      id,
      ownerId,
      name: displayName(file.name),
      type: file.type || 'application/octet-stream',
      size: file.size,
      storageKey: `${this.config.keyPrefix}users/${ownerId}/${id}`,
      createdAt: new Date().toISOString(),
    };

    // BEGIN IMMEDIATE takes SQLite's write lock up front, so even several processes on one
    // database file check and insert one at a time.
    if (!this.files.reserve.immediate(record, this.config.quotaBytes)) {
      const { used, quota } = this.usage(ownerId);

      throw new PayloadTooLargeException(
        `Quota exceeded: ${used} of ${quota} bytes used, this file needs ${file.size}`,
      );
    }

    try {
      await this.storage.write(record.storageKey, file, { type: record.type });
    } catch (error) {
      // Give the reserved bytes back; the file was never listed.
      this.files.delete(id);

      throw error;
    }

    this.files.markReady(id);

    return toStoredFile(record);
  }

  /** The owner's file; 404 for a missing file and for anyone else's alike. */
  get(id: string, ownerId: string): FileRecord {
    const file = this.files.findOwned(id, ownerId);

    if (!file) throw new NotFoundException(`No file ${id}`);

    return file;
  }

  /** The bytes, streamed from the disk. */
  open(file: FileRecord): ReadableStream<Uint8Array> {
    return this.storage.stream(file.storageKey);
  }

  async remove(id: string, ownerId: string): Promise<void> {
    const file = this.get(id, ownerId);

    await this.storage.delete(file.storageKey);
    this.files.delete(file.id);
  }

  /** A link anyone can open until it expires. Deleting the file makes it stop working. */
  createLink(id: string, ownerId: string, expiresIn: number): { url: string; expiresAt: string } {
    const file = this.get(id, ownerId);
    const exp = Math.floor(Date.now() / 1000) + expiresIn;
    const token = this.tokens.sign({ typ: 'link', file: file.id, exp });

    return {
      url: `${this.config.publicUrl}/links/${token}`,
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  /** The file a link opens: 403 for a forged or altered link, 410 once it has expired. */
  resolveLink(token: string): FileRecord {
    const verified = this.tokens.verify(token);

    if (!verified || verified.payload.typ !== 'link')
      throw new HttpException(403, 'This link is not valid');

    if (verified.expired) throw new HttpException(410, 'This link has expired');

    const file = this.files.findById(verified.payload.file);

    if (!file) throw new NotFoundException('This file no longer exists');

    return file;
  }
}
