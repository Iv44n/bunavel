import { BadRequestException, Injectable, NotFoundException, inject } from 'bunavel';
import { S3Disk, Storage, type Disk, type StorageData } from 'bunavel/storage';
import { FILES_OPTIONS } from './files.constants';
import type { StoredFile } from './interfaces/stored-file.interface';

const isMissing = (error: unknown) => (error as { code?: string }).code === 'NoSuchKey';

@Injectable()
export class FilesService {
  private readonly storage = inject(Storage);
  private readonly prefix = inject(FILES_OPTIONS).keyPrefix;

  private disk(name: string): Disk {
    if (!this.storage.diskNames.includes(name))
      throw new NotFoundException(
        `No disk "${name}" (disks: ${this.storage.diskNames.join(', ')})`,
      );

    return this.storage.disk(name);
  }

  private key(name: string): string {
    return `${this.prefix}files/${name}`;
  }

  async save(disk: string, name: string, data: StorageData): Promise<StoredFile> {
    const size = await this.disk(disk).write(this.key(name), data);

    return { disk, name, size };
  }

  /** Every file on the disk, following list() pages of up to 1000 keys. */
  async list(disk: string): Promise<StoredFile[]> {
    const from = this.disk(disk);
    const prefix = this.key('');
    const files: StoredFile[] = [];
    let continuationToken: string | undefined;

    do {
      const page = await from.list({ prefix, continuationToken });

      for (const object of page.contents ?? [])
        files.push({ disk, name: object.key.slice(prefix.length), size: object.size ?? 0 });

      continuationToken = page.nextContinuationToken;
    } while (continuationToken);

    return files;
  }

  /** The file's body as a stream, with its content type; 404 when it doesn't exist. */
  async open(disk: string, name: string): Promise<{ body: ReadableStream; type: string }> {
    const from = this.disk(disk);

    try {
      const { type } = await from.stat(this.key(name));

      return { body: from.stream(this.key(name)), type };
    } catch (error) {
      if (isMissing(error)) throw new NotFoundException(`No file "${name}" on ${disk}`);

      throw error;
    }
  }

  /** Copies a file to another disk, passing its body stream to the target disk. */
  async copy(disk: string, name: string, target: string): Promise<StoredFile> {
    if (disk === target) throw new BadRequestException('Copy to another disk, not the same one');

    const { body } = await this.open(disk, name);

    return this.save(target, name, new Response(body));
  }

  /** A signed download URL. Only S3 disks can sign one; the local disk serves through the app. */
  presign(disk: string, name: string, expiresIn: number): { url: string; expiresIn: number } {
    const from = this.disk(disk);

    if (!(from instanceof S3Disk)) throw new BadRequestException(`The ${disk} disk can't presign`);

    return { url: from.presign(this.key(name), { expiresIn }), expiresIn };
  }

  async remove(disk: string, name: string): Promise<void> {
    await this.disk(disk).delete(this.key(name));
  }
}
