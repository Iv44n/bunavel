import { inject } from '@bunavel/core';
import { Mount, type Mountable } from '@bunavel/http';
import { LocalDisk } from './disks/local-disk';
import { Storage } from './storage.service';

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/**
 * Serves the signed URLs of every configured `LocalDisk` with a `url`, under the path those
 * URLs share (`/files` for one disk at `/files`, or for disks at `/files/a` and `/files/b`).
 * Disabled when no disk signs URLs.
 */
@Mount()
export class StorageMount implements Mountable {
  private readonly storage = inject(Storage);
  private served: { disks: LocalDisk[]; path: string | null } | undefined;

  get path(): string | null {
    return this.resolve().path;
  }

  fetch(req: Request): Promise<Response> | Response {
    const { pathname } = new URL(req.url);
    // Paths never nest (checked at boot), so at most one disk matches.
    const disk = this.resolve().disks.find((d) => under(pathname, d.servePath!));

    return disk ? disk.serve(req) : new Response('Not Found', { status: 404 });
  }

  private resolve(): { disks: LocalDisk[]; path: string | null } {
    if (this.served) return this.served;

    const named = new Map<LocalDisk, string>();

    for (const name of this.storage.diskNames) {
      const disk = this.storage.disk(name);

      if (disk instanceof LocalDisk && disk.servePath !== null && !named.has(disk))
        named.set(disk, name);
    }

    const disks = [...named.keys()];

    for (const a of disks) {
      for (const b of disks) {
        if (a !== b && under(a.servePath!, b.servePath!))
          throw new Error(
            `StorageModule: disks "${named.get(a)}" and "${named.get(b)}" sign URLs under overlapping paths (${a.servePath}, ${b.servePath}); give each its own \`url\` path`,
          );

        // Signatures cover the disk's path, so this is defence in depth: a leaked or weak
        // secret should expose one disk, not all of them.
        if (a !== b && a.sharesSecretWith(b))
          throw new Error(
            `StorageModule: disks "${named.get(a)}" and "${named.get(b)}" sign URLs with the same \`secret\`; give each its own`,
          );
      }
    }

    this.served = {
      disks,
      path: commonPath(
        disks.map((d) => d.servePath!),
        named,
      ),
    };

    return this.served;
  }
}

/** The longest path every served path is under, segment by segment; null for none. */
function commonPath(paths: string[], named: Map<LocalDisk, string>): string | null {
  if (paths.length === 0) return null;

  if (paths.length === 1) return paths[0]!;

  const split = paths.map((p) => p.split('/'));
  const common: string[] = [];

  for (let i = 0; split.every((s) => i < s.length && s[i] === split[0]![i]); i++)
    common.push(split[0]![i]!);

  const path = common.join('/');

  if (path === '')
    throw new Error(
      `StorageModule: the disks that sign URLs (${[...named.values()].join(', ')}) are served under one route, so their \`url\` paths need a common first segment (as /files/a and /files/b), not ${paths.join(', ')}`,
    );

  return path;
}
