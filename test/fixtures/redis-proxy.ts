import type { RedisClient } from 'bun';
import { connect, createServer, type Socket } from 'node:net';

/**
 * TCP proxy in front of Redis. `refuse` drops new connections; `hole` accepts and forwards nothing;
 * `stall` makes new connections pass only their first `stallAfter` replies (default 1: the
 * handshake), then go quiet. `delay` holds every reply back that many ms. Tests drop connections through it, never with a server-wide
 * `CLIENT KILL TYPE ...`: the Redis is shared with other test files, which may be running.
 */
export function redisProxy(target: string) {
  const { hostname, port } = new URL(target);
  const sockets = new Set<Socket>();
  /** Each upstream socket with the id Redis gave its connection (undefined if it closed first). */
  const upstreams = new Map<Socket, Promise<number | undefined>>();

  type Mode = 'pass' | 'refuse' | 'hole' | 'stall';
  const state = { mode: 'pass' as Mode, stallAfter: 1, delay: 0 };
  const server = createServer((client) => {
    if (state.mode === 'refuse') return void client.destroy();

    const upstream = connect(Number(port) || 6379, hostname);

    sockets.add(client).add(upstream);
    let identified!: (id: number | undefined) => void;

    upstreams.set(upstream, new Promise((resolve) => (identified = resolve)));
    // Ask Redis for this connection's id before anything else and keep the reply to ourselves:
    // kill() then names the connection exactly, whatever address the server sees it from (a
    // published container port hides the proxy's). A Redis with a password would need AUTH first.
    upstream.write('*2\r\n$6\r\nCLIENT\r\n$2\r\nID\r\n');
    let head: Buffer | undefined = Buffer.alloc(0);
    const stall = state.mode === 'stall';
    const allowed = state.stallAfter;
    let replies = 0;

    client.on('data', (d) => void (state.mode !== 'hole' && upstream.write(d)));
    upstream.on('data', (d: Buffer) => {
      if (head !== undefined) {
        head = Buffer.concat([head, d]);
        const eol = head.indexOf('\r\n');

        if (eol === -1) return;

        identified(Number(head.subarray(1, eol).toString())); // ":<id>\r\n" (RESP2: before HELLO)
        d = head.subarray(eol + 2);
        head = undefined;

        if (d.length === 0) return;
      }

      if (state.mode === 'hole' || (stall && replies++ >= allowed)) return;

      // Same delay for every chunk: they stay in order.
      if (state.delay > 0)
        setTimeout(() => void (client.destroyed || client.write(d)), state.delay);
      else client.write(d);
    });

    const end = () => {
      identified(undefined);
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
      upstreams.delete(upstream);
    };

    for (const s of [client, upstream]) s.on('close', end).on('error', end);
  });

  server.listen(0, '127.0.0.1');
  const address = server.address();
  const listening = typeof address === 'object' && address ? address.port : 0;

  const killAll = () => {
    for (const s of sockets) s.destroy();
  };

  return {
    url: `redis://127.0.0.1:${listening}`,
    get mode() {
      return state.mode;
    },
    set mode(m: Mode) {
      state.mode = m;
    },
    set stallAfter(n: number) {
      state.stallAfter = n;
    },
    set delay(ms: number) {
      state.delay = ms;
    },
    killAll,
    /** Connections open through the proxy to Redis. */
    get connections() {
      return upstreams.size;
    },
    /**
     * Has Redis close this proxy's connections (CLIENT KILL ID), as a server-side drop does.
     * A connection still opening is waited for. When it resolves the server has dropped them,
     * so their subscriptions are gone already.
     */
    async kill(adm: RedisClient) {
      const ids = await Promise.all(upstreams.values());

      for (const id of ids) {
        // Already gone is fine.
        if (id !== undefined) await adm.send('CLIENT', ['KILL', 'ID', String(id)]).catch(() => {});
      }
    },
    stop: () => {
      killAll();
      server.close();
    },
  };
}
