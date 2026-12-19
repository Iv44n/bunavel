# @bunavel/storage

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

`StorageModule` on Bun's native S3 client, for S3 and S3-compatible object storage, plus a local
file-system disk (`LocalDisk`) with signed URLs.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/storage`.

## Example

```ts
import { Injectable, Module, inject } from 'bunavel';
import { Storage, StorageModule } from 'bunavel/storage';

@Injectable()
export class CatPhotos {
  private readonly storage = inject(Storage);

  async save(id: string, file: File) {
    await this.storage.write(`cats/${id}`, file, { type: file.type });

    return this.storage.presign(`cats/${id}`, { expiresIn: 3600 });
  }
}

@Module({
  imports: [StorageModule.forRoot()],
  providers: [CatPhotos],
})
export class AppModule {}
```

## Documentation

- [/docs/application/file-storage](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/file-storage.mdx)

## License

MIT
