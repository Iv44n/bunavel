import { inject } from '@bunavel/core';
import type { Server } from 'bun';
import { Mount, type Mountable } from '@bunavel/http';
import { INNGEST_OPTIONS } from './inngest.constants';
import { InngestRegistry } from './inngest.registry';

/** Mounts the serve handler at `options.path`: exactly that path, nothing under it. */
@Mount()
export class InngestMount implements Mountable {
  private readonly options = inject(INNGEST_OPTIONS);
  private readonly registry = inject(InngestRegistry);
  readonly exact = true;
  get path(): string | null {
    if (this.options.path !== undefined) return this.options.path;

    return this.options.mode === 'connect' ? null : '/api/inngest';
  }
  async fetch(req: Request, server: Server<unknown>): Promise<Response> {
    let forward = req;

    if (req.body) {
      // Read the whole body while Bun's idleTimeout still applies, so a stalled upload is reset.
      let body: ArrayBuffer;

      try {
        body = await req.arrayBuffer();
      } catch (error) {
        // The client went away (or idleTimeout reset it) mid-upload: nobody reads this reply.
        if (req.signal.aborted || (error instanceof Error && error.name === 'AbortError'))
          return new Response(null, { status: 400 });

        throw error; // e.g. middleware already read the body
      }

      forward = new Request(req.url, { method: req.method, headers: req.headers, body });
    }

    // Only POSTs run steps, which may take far longer than idleTimeout with nothing written
    // until they return: don't let Bun reset them (Inngest times steps out itself).
    if (req.method !== 'POST') return this.registry.fetch(forward);

    server.timeout(req, 0);

    try {
      return await this.registry.fetch(forward);
    } finally {
      // The timeout stays on the keep-alive socket after the response: restore it.
      server.timeout(req, this.options.idleTimeout ?? 10);
    }
  }
}
