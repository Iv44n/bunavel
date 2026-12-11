// A TCP or TLS peer that reads nothing until told to, for socket backpressure checks.
import { afterAll } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { until } from './microservices-helpers';

// A throwaway self-signed certificate, for the TLS muxer case.
const openssl = Bun.which('openssl');
const dir = mkdtempSync(join(tmpdir(), 'bunavel-rmq-batching-'));

afterAll(() => rmSync(dir, { recursive: true, force: true }));
export const haveCerts =
  openssl !== null &&
  Bun.spawnSync(
    [openssl, 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'key.pem']
      .concat(['-out', 'cert.pem', '-days', '1', '-subj', '/CN=localhost'])
      .concat(['-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1']),
    { cwd: dir, stderr: 'ignore' },
  ).exitCode === 0;

/** A peer that reads nothing until `resume()`, then collects every byte. */
export async function slowPeer(secure: boolean) {
  const received: Buffer[] = [];
  let peer: net.Socket | undefined;

  const onSocket = (s: net.Socket) => {
    peer = s;
    s.pause();
    s.on('data', (d: Buffer) => received.push(d));
  };

  const server = secure
    ? tls.createServer(
        { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) },
        onSocket,
      )
    : net.createServer(onSocket);

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  const socket: net.Socket = secure
    ? tls.connect({ port, host: '127.0.0.1', rejectUnauthorized: false })
    : net.connect(port, '127.0.0.1');

  await new Promise((r) => socket.once(secure ? 'secureConnect' : 'connect', r));
  await until(() => peer !== undefined);

  return {
    socket,
    received,
    resume: () => peer!.resume(),
    close: () => {
      socket.destroy();
      peer?.destroy();
      server.close();
    },
  };
}
