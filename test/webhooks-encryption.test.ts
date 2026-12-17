import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { WebhookEndpoints, WebhooksStorage } from 'bunavel/webhooks';
import { SecretBox } from '../packages/webhooks/src/crypto/secret-box';
import { bootWebhooks, type Booted } from './fixtures/webhooks-app';

const key = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
const hexKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');

describe('SecretBox', () => {
  test('seals with AES-GCM and opens; the endpoint id is bound as associated data', async () => {
    const box = new SecretBox([key()]);
    const sealed = await box.seal('whsec_abc', 'endpoint:ep_1');

    expect(sealed).toMatch(/^enc:v1:[0-9a-f]{12}:/);
    expect(sealed).not.toContain('whsec_abc');
    expect(await box.open(sealed, 'endpoint:ep_1')).toBe('whsec_abc');
    await expect(box.open(sealed, 'endpoint:ep_2')).rejects.toThrow(/decrypt/);
    // Two seals of one secret differ (random IV).
    expect(await box.seal('whsec_abc', 'endpoint:ep_1')).not.toBe(sealed);
  });

  test('a tampered ciphertext fails to open', async () => {
    const box = new SecretBox([key()]);
    const sealed = await box.seal('whsec_abc', 'a');
    const parts = sealed.split(':');
    const ct = Buffer.from(parts[4]!, 'base64');

    ct[0] = ct[0]! ^ 1;
    parts[4] = ct.toString('base64');
    await expect(box.open(parts.join(':'), 'a')).rejects.toThrow();
  });

  test('rotation: the first key seals, every key opens; an unknown key is named', async () => {
    const [k1, k2] = [key(), hexKey()];
    const old = new SecretBox([k1]);
    const sealedOld = await old.seal('s1', 'a');
    const rotated = new SecretBox([k2, k1]);

    expect(await rotated.open(sealedOld, 'a')).toBe('s1');
    expect(await rotated.stale(sealedOld)).toBe(true);
    const sealedNew = await rotated.seal('s2', 'a');

    expect(await rotated.stale(sealedNew)).toBe(false);
    await expect(old.open(sealedNew, 'a')).rejects.toThrow(/isn't in encryption.keys/);
  });

  test('without keys, values pass through as they are', async () => {
    const box = new SecretBox([]);

    expect(await box.seal('whsec_x', 'a')).toBe('whsec_x');
    expect(await box.open('whsec_x', 'a')).toBe('whsec_x');
  });

  test('keys must be 32 bytes', () => {
    expect(() => new SecretBox(['dG9vIHNob3J0'])).toThrow(/32 bytes/);
  });
});

describe('secrets at rest', () => {
  const booted: Booted[] = [];
  const sql = new SQL(':memory:');

  afterEach(async () => {
    while (booted.length) await booted.pop()!.close();
  });

  test('are stored sealed, sign correctly, and re-seal under a new first key', async () => {
    const k1 = key();
    const store = { sql, migrate: true };
    const first = await bootWebhooks({ store, encryption: { keys: [k1] } }, { sql });

    booted.push(first);
    const scope = { tenant: 't' };
    const { endpoint, secret } = await first.app
      .get(WebhookEndpoints)
      .create(scope, { url: 'https://h.example.com/', eventTypes: ['*'] });
    const [row] = await sql<
      Array<{ secret: string }>
    >`select secret from bunavel_webhook_endpoints`;

    expect(row!.secret).toMatch(/^enc:v1:/);
    expect(row!.secret).not.toContain(secret.slice(6));
    expect(await first.app.get(WebhookEndpoints).getSecret(scope, endpoint.id)).toBe(secret);
    await first.close();
    booted.pop();

    // Restart with a new key first: old secrets still open, and re-encryption moves them.
    const k2 = key();
    const second = await bootWebhooks({ store, encryption: { keys: [k2, k1] } }, { sql });

    booted.push(second);
    const endpoints = second.app.get(WebhookEndpoints);

    expect(await endpoints.getSecret(scope, endpoint.id)).toBe(secret);
    expect(await endpoints.reencryptSecrets()).toBe(1);
    expect(await endpoints.reencryptSecrets()).toBe(0);
    await second.close();
    booted.pop();

    // Now the old key can go.
    const third = await bootWebhooks({ store, encryption: { keys: [k2] } }, { sql });

    booted.push(third);
    expect(await third.app.get(WebhookEndpoints).getSecret(scope, endpoint.id)).toBe(secret);
    const stored = (await third.app.get(WebhooksStorage).store.getEndpoint(endpoint.id))!.secret;

    expect(stored).toMatch(/^enc:v1:/);
  });
});
