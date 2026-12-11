/**
 * A TCP proxy on 127.0.0.1 for outage tests: `drop()` cuts every connection through it,
 * `stop()` also stops listening (a server that is down), and `start()` listens again on
 * the same port. `hold()` keeps what the upstream sends from its clients until `release()`
 * (a server whose answers are late).
 */
import type { Socket, TCPSocketListener } from 'bun';

interface Pipe {
  peer: Socket<Pipe> | undefined;
  /** Bytes the peer hasn't taken yet. */
  queue: Uint8Array[];
  /** Bytes a client sent before its upstream connected. */
  early?: Uint8Array[];
}

function write(socket: Socket<Pipe>, pipe: Pipe, data: Uint8Array): void {
  if (pipe.queue.length) return void pipe.queue.push(data);

  const n = socket.write(data);

  if (n < data.length) pipe.queue.push(data.subarray(n));
}

function flush(socket: Socket<Pipe>, pipe: Pipe): void {
  while (pipe.queue.length) {
    const head = pipe.queue[0]!;
    const n = socket.write(head);

    if (n < head.length) return void (pipe.queue[0] = head.subarray(n));

    pipe.queue.shift();
  }
}

export async function tcpProxy(upstreamHost: string, upstreamPort: number) {
  const sockets = new Set<Socket<Pipe>>();
  let listener: TCPSocketListener<Pipe> | undefined;
  let port = 0;
  let holding: Array<[Socket<Pipe>, Uint8Array]> | undefined;

  const start = () => {
    listener = Bun.listen<Pipe>({
      hostname: '127.0.0.1',
      port,
      socket: {
        open(client) {
          const toUpstream: Pipe = { peer: undefined, queue: [] };

          client.data = { peer: undefined, queue: [] };
          sockets.add(client);
          void Bun.connect<Pipe>({
            hostname: upstreamHost,
            port: upstreamPort,
            data: toUpstream,
            socket: {
              open(upstream) {
                sockets.add(upstream);
                upstream.data.peer = client;
                client.data.peer = upstream;

                for (const chunk of client.data.early ?? []) write(upstream, upstream.data, chunk);
              },
              data(upstream, chunk) {
                const bytes = new Uint8Array(chunk);

                if (holding) return void holding.push([client, bytes]);

                write(client, client.data, bytes);
              },
              drain(upstream) {
                flush(upstream, upstream.data);
              },
              close(upstream) {
                sockets.delete(upstream);
                client.end();
              },
              error(upstream) {
                upstream.end();
              },
            },
          }).catch(() => client.end());
        },
        data(client, chunk) {
          const upstream = client.data.peer;
          const bytes = new Uint8Array(chunk);

          if (upstream) return write(upstream, upstream.data, bytes);

          (client.data.early ??= []).push(bytes);
        },
        drain(client) {
          flush(client, client.data);
        },
        close(client) {
          sockets.delete(client);
          client.data.peer?.end();
        },
        error(client) {
          client.end();
        },
      },
    });
    port = listener.port;
  };

  start();

  return {
    get port() {
      return port;
    },
    /** `<scheme>://127.0.0.1:<port>`. */
    url(scheme: string) {
      return `${scheme}://127.0.0.1:${port}`;
    },
    /** Hold what the upstream sends, from now until release(). */
    hold() {
      holding ??= [];
    },
    /** Send what was held, in order, and stop holding. */
    release() {
      const held = holding ?? [];

      holding = undefined;

      for (const [client, bytes] of held) write(client, client.data, bytes);
    },
    /** Cut every connection through the proxy; it keeps listening. */
    drop() {
      holding = undefined;

      for (const socket of sockets) socket.terminate();

      sockets.clear();
    },
    /** Cut every connection and stop listening. */
    stop() {
      listener?.stop(true);
      listener = undefined;
      this.drop();
    },
    start,
  };
}
