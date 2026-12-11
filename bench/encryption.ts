// AES-256-GCM under Bun: Web Crypto (crypto.subtle) against node:crypto's createCipheriv,
// then bunavel's Encryption (encrypt/decrypt to a token, and the blind-index hash()).
//
//   bun bench/encryption.ts
//   N=50000 bun bench/encryption.ts
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Encryption, generateKey } from 'bunavel/auth';

const N = Number(process.env.N ?? 20_000);
const SIZES = [64, 1024, 64 * 1024, 1024 * 1024];

async function rate(label: string, n: number, run: () => unknown): Promise<number> {
  // Awaited only when it returns a promise: Encryption is synchronous, crypto.subtle is not.
  const isAsync = run() instanceof Promise;

  for (let i = 0; i < Math.min(n, 200); i++) await run(); // warm up

  const start = Bun.nanoseconds();

  if (isAsync) for (let i = 0; i < n; i++) await run();
  else for (let i = 0; i < n; i++) run();

  const ms = (Bun.nanoseconds() - start) / 1e6;
  const perSec = Math.round(n / (ms / 1000));

  console.error(`${label.padEnd(44)} ${perSec.toLocaleString().padStart(12)} ops/s`);

  return perSec;
}

const keyBytes = new Uint8Array(randomBytes(32));
const subtleKey = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, [
  'encrypt',
  'decrypt',
]);

console.error('# raw AES-256-GCM, fresh 12-byte IV per encryption');

for (const size of SIZES) {
  const data = new Uint8Array(randomBytes(size));
  const n = size >= 64 * 1024 ? Math.max(200, N / 50) : N;
  const iv = crypto.getRandomValues(new Uint8Array(12));

  await rate(`subtle  encrypt ${size}B`, n, () =>
    crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: crypto.getRandomValues(new Uint8Array(12)) },
      subtleKey,
      data,
    ),
  );
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, subtleKey, data);

  await rate(`subtle  decrypt ${size}B`, n, () =>
    crypto.subtle.decrypt({ name: 'AES-GCM', iv }, subtleKey, sealed),
  );
  await rate(`node    encrypt ${size}B`, n, () => {
    const c = createCipheriv('aes-256-gcm', keyBytes, randomBytes(12));
    const out = Buffer.concat([c.update(data), c.final()]);

    return [out, c.getAuthTag()];
  });
  const c = createCipheriv('aes-256-gcm', keyBytes, iv);
  const out = Buffer.concat([c.update(data), c.final()]);
  const tag = c.getAuthTag();

  await rate(`node    decrypt ${size}B`, n, () => {
    const d = createDecipheriv('aes-256-gcm', keyBytes, iv);

    d.setAuthTag(tag);

    return Buffer.concat([d.update(out), d.final()]);
  });
}

console.error('\n# Encryption (token in, token out)');
const enc = new Encryption({ keys: [{ id: 'k1', key: generateKey() }], hashKey: generateKey() });

for (const size of [64, 1024, 64 * 1024]) {
  const text = 'x'.repeat(size);
  const n = size >= 64 * 1024 ? Math.max(200, N / 50) : N;

  await rate(`encrypt ${size}B string`, n, () => enc.encrypt(text));
  const token = await enc.encrypt(text);

  await rate(`decrypt ${size}B string`, n, () => enc.decrypt(token));
}

const json = { id: 42, email: 'ada@example.com', roles: ['admin', 'ops'] };

await rate('encryptJson small object', N, () => enc.encryptJson(json));
const jsonToken = await enc.encryptJson(json);

await rate('decryptJson small object', N, () => enc.decryptJson(jsonToken));
await rate('hash (blind index) email', N * 5, () => enc.hash('ada@example.com'));
