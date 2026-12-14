import { join } from 'node:path';
import { Injectable, InjectionToken, inject, randomFilename } from 'bunavel';
import type { StoredPhoto } from './interfaces/stored-photo.interface';

export const UPLOAD_DIR = new InjectionToken<string>('UPLOAD_DIR');

@Injectable()
export class PhotosService {
  private readonly dir = inject(UPLOAD_DIR);

  async save(file: File): Promise<StoredPhoto> {
    // A UUIDv7 plus the extension: the client's file name never decides where a file goes.
    const name = randomFilename(file);

    await Bun.write(join(this.dir, name), file);

    return { name, size: file.size, type: file.type, originalName: file.name };
  }

  /** The stored file, or undefined. `name` is validated by the route's params schema. */
  async find(name: string): Promise<Blob | undefined> {
    const file = Bun.file(join(this.dir, name));

    return (await file.exists()) ? file : undefined;
  }
}
