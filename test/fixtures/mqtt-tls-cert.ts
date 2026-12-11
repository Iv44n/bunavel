/**
 * Throwaway self-signed certificates, made with openssl: one for 127.0.0.1 and localhost,
 * one (`other-`) for another name.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const openssl = Bun.which('openssl');
const dir = mkdtempSync(join(tmpdir(), 'bunavel-mqtt-tls-'));
/** Makes a self-signed key and certificate for `names` (subjectAltName entries). */
const make = (prefix: string, cn: string, names: string): boolean =>
  openssl !== null &&
  Bun.spawnSync(
    [
      openssl,
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      `${prefix}key.pem`,
      '-out',
      `${prefix}cert.pem`,
      '-days',
      '1',
      '-subj',
      `/CN=${cn}`,
      '-addext',
      `subjectAltName=${names}`,
    ],
    { cwd: dir },
  ).exitCode === 0;

// One for 127.0.0.1 and localhost; one for another name only (a name mismatch).
const made =
  make('', 'localhost', 'DNS:localhost,IP:127.0.0.1') && make('other-', 'other', 'DNS:other');

// Read once and the directory removed at once: every test file importing this shares them.
const NAMES = ['key.pem', 'cert.pem', 'other-key.pem', 'other-cert.pem'] as const;
const files = made
  ? Object.fromEntries(NAMES.map((name) => [name, readFileSync(join(dir, name), 'utf8')]))
  : undefined;

rmSync(dir, { recursive: true, force: true });

export const haveCerts = files !== undefined;

/** The PEM text of one of the files. */
export const pem = (name: (typeof NAMES)[number]): string => files![name]!;
