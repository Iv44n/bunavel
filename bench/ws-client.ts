/**
 * Closed-loop WebSocket echo load: `conns` connections, each sending one message and waiting
 * for its reply before the next, for `warmup` + `seconds`; only the timed part is counted.
 *
 *   bun ws-client.ts <url> <ws|socketio> <conns> <seconds> <warmupSeconds>
 *
 * Prints `{ ok, bad, stalled, sample }` (sample: RTTs in ms, at most 5000) as one JSON line.
 */
import { io, type Socket } from 'socket.io-client';

const [url, protocol, conns = '16', seconds = '5', warmup = '1'] = process.argv.slice(2) as [
  string,
  string,
  string?,
  string?,
  string?,
];
const DATA = { id: 42, text: 'hello' };
const MESSAGE = JSON.stringify({ event: 'echo', data: DATA });
const EXPECTED = MESSAGE;

/**
 * One connection: `echo` resolves with whether the reply was the echo; `open` is false once it
 * closed; `fail` settles a pending echo as lost and closes, for a reply that never comes.
 */
type Client = {
  echo: () => Promise<boolean>;
  open: () => boolean;
  close: () => void;
  fail: () => void;
};

/** A Bun WebSocket that sends `MESSAGE` and resolves with whether the reply was the echo. */
async function wsEcho(): Promise<Client> {
  const ws = new WebSocket(url);

  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error(`could not connect to ${url}`));
  });
  let pending: ((ok: boolean) => void) | undefined;

  ws.onmessage = (event) => {
    const resolve = pending;

    pending = undefined;
    resolve?.(event.data === EXPECTED);
  };

  ws.onclose = () => pending?.(false);

  return {
    echo: () =>
      new Promise<boolean>((resolve) => {
        if (ws.readyState !== WebSocket.OPEN) return resolve(false);

        pending = resolve;
        ws.send(MESSAGE);
      }),
    open: () => ws.readyState === WebSocket.OPEN,
    close: () => ws.close(),
    fail: () => {
      const resolve = pending;

      pending = undefined;
      ws.close();
      resolve?.(false);
    },
  };
}

/**
 * socket.io over its WebSocket transport only; the gateway's return value is the ack. An ack
 * still pending when the socket disconnects never comes, so it races the disconnect.
 */
async function ioEcho(): Promise<Client> {
  const socket: Socket = io(url, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
  });

  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  let drop!: (value: undefined) => void;
  const disconnected = new Promise<undefined>((resolve) => {
    drop = resolve;
    socket.once('disconnect', () => resolve(undefined));
  });

  return {
    echo: async () =>
      JSON.stringify(await Promise.race([socket.emitWithAck('echo', DATA), disconnected])) ===
      JSON.stringify(DATA),
    open: () => socket.connected,
    close: () => socket.close(),
    fail: () => {
      socket.close();
      drop(undefined);
    },
  };
}

const clients = await Promise.all(
  Array.from({ length: Number(conns) }, () => (protocol === 'socketio' ? ioEcho() : wsEcho())),
);
const start = performance.now();
const timedFrom = start + Number(warmup) * 1000;
const deadline = timedFrom + Number(seconds) * 1000;
const latencies: number[] = [];
let ok = 0;
let bad = 0;
// A reply that never comes (the server stalled or dropped a frame with the socket open) would
// leave its loop awaiting for good. Past the deadline plus a grace period, every connection
// still waiting is failed, and the result says so. One timer, nothing per message.
const GRACE_MS = 2000;
let stalled = 0;
let active = clients.length; // connections whose loop hasn't ended
const watchdog = setTimeout(
  () => {
    stalled = active;

    for (const c of clients) c.fail();
  },
  deadline - performance.now() + GRACE_MS,
);

await Promise.all(
  clients.map(async (client) => {
    try {
      await loop(client);
    } finally {
      active--;
    }
  }),
);

async function loop(client: Client) {
  while (performance.now() < deadline) {
    const t = performance.now();
    const good = await client.echo();

    // A closed connection answers at once with nothing: one error, and this loop stops
    // rather than spinning on microtasks and starving the others.
    if (!good && !client.open()) {
      bad++;
      break;
    }

    if (t < timedFrom) continue;

    latencies.push(performance.now() - t);

    if (good) ok++;
    else bad++;
  }
}

clearTimeout(watchdog);

for (const c of clients) c.close();

const step = Math.max(1, Math.floor(latencies.length / 5000));

console.log(
  JSON.stringify({ ok, bad, stalled, sample: latencies.filter((_, i) => i % step === 0) }),
);
process.exit(0);
