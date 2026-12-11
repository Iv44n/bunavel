import { afterEach, describe, expect, test } from 'bun:test';
import type { Server } from 'bun';
import {
  AddressPolicy,
  HttpWebhookTransport,
  InvalidWebhookEndpointError,
  WebhookDestinationBlockedError,
  type WebhookRequest,
} from 'bunavel/webhooks';

const strict = new AddressPolicy({ allowPrivateNetworks: false, allowedAddresses: [] });
const lax = new AddressPolicy({ allowPrivateNetworks: true, allowedAddresses: [] });

describe('the address policy', () => {
  const blockedAlways = [
    '169.254.169.254',
    '169.254.170.2',
    '100.100.100.200',
    'fd00:ec2::254',
    '0.0.0.0',
    '0.1.2.3',
    '224.0.0.1',
    '255.255.255.255',
    '240.0.0.1',
    '::',
    'ff02::1',
    // IPv4 hidden in IPv6 forms is judged as that IPv4
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe',
    '64:ff9b::169.254.169.254',
    '2002:a9fe:a9fe::1',
  ];
  const privateOnes = [
    '10.0.0.1',
    '172.16.5.4',
    '172.31.255.255',
    '192.168.1.1',
    '127.0.0.1',
    '127.1.2.3',
    '100.64.0.1',
    '169.254.1.1',
    '198.18.0.1',
    '192.0.2.1',
    '::1',
    'fd00::1',
    'fc00::1',
    'fe80::1',
    'fec0::1',
    '2001:db8::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::127.0.0.1',
    '64:ff9b::10.0.0.1',
    '2002:0a00:0001::1',
    '2001::1', // Teredo
    '4000::1', // outside 2000::/3
    '3fff::1', // documentation (RFC 9637)
  ];
  const publicOnes = [
    '8.8.8.8',
    '1.1.1.1',
    '172.32.0.1',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
    '64:ff9b::8.8.8.8',
  ];

  test.each(blockedAlways)('%s is blocked, even with allowPrivateNetworks', (ip) => {
    expect(strict.check(ip)).toMatchObject({ allowed: false });
    expect(lax.check(ip)).toEqual({ allowed: false, reason: 'metadata-or-reserved' });
  });

  test.each(privateOnes)('%s is private: blocked unless allowed', (ip) => {
    expect(strict.check(ip)).toEqual({ allowed: false, reason: 'private-network' });
    expect(lax.check(ip)).toEqual({ allowed: true });
  });

  test.each(publicOnes)('%s is public', (ip) => {
    expect(strict.check(ip)).toEqual({ allowed: true });
  });

  test('allowedAddresses opens one private range, never metadata', () => {
    const p = new AddressPolicy({
      allowPrivateNetworks: false,
      allowedAddresses: ['10.1.2.0/24', '169.254.0.0/16'],
    });

    expect(p.check('10.1.2.9')).toEqual({ allowed: true });
    expect(p.check('10.1.3.9')).toMatchObject({ allowed: false });
    expect(p.check('169.254.169.254')).toMatchObject({
      allowed: false,
      reason: 'metadata-or-reserved',
    });
  });

  test('garbage is not an address', () => {
    expect(strict.check('example.com')).toEqual({ allowed: false, reason: 'not-an-ip' });
    expect(strict.check('1.2.3')).toEqual({ allowed: false, reason: 'not-an-ip' });
    expect(strict.check('fe80::1%eth0')).toEqual({ allowed: false, reason: 'not-an-ip' });
  });
});

const servers: Server<unknown>[] = [];

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
});

function serve(fetch: (req: Request) => Response | Promise<Response>): number {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch });

  servers.push(server);

  return server.port!;
}

const request = (url: string): WebhookRequest => ({
  url,
  headers: { 'content-type': 'application/json' },
  body: '{"a":1}',
  deliveryId: 'dlv_1',
  messageId: 'msg_1',
  endpointId: 'ep_1',
  tenant: 't',
  type: 'x',
  attempt: 1,
});
const opts = () => ({ signal: AbortSignal.timeout(5000), maxResponseSize: 16 });

describe('HttpWebhookTransport', () => {
  const blockedSend = async (transport: HttpWebhookTransport, url: string) => {
    try {
      await transport.send(request(url), opts());
    } catch (error) {
      return error;
    }

    return undefined;
  };

  test('https only by default; credentials, localhost and metadata names are refused', async () => {
    const t = new HttpWebhookTransport({
      allowHttp: false,
      allowPrivateNetworks: false,
      allowedAddresses: [],
    });

    for (const url of [
      'http://example.com/hook',
      'https://user:pw@example.com/hook',
      'https://localhost/hook',
      'https://api.localhost/hook',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::ffff:169.254.169.254]/',
      'https://0x7f.1/', // WHATWG URL normalizes this to 127.0.0.1
      'https://2130706433/', // and this
      'ftp://example.com/',
    ])
      expect(await blockedSend(t, url)).toBeInstanceOf(WebhookDestinationBlockedError);
  });

  test('a name resolving to any private address is blocked, before connecting', async () => {
    let connected = false;
    const port = serve(() => {
      connected = true;

      return new Response('ok');
    });
    const t = new HttpWebhookTransport({
      allowHttp: true,
      allowPrivateNetworks: false,
      allowedAddresses: [],
      lookup: async () => [{ address: '93.184.215.14' }, { address: '127.0.0.1' }],
    });
    const error = await blockedSend(t, `http://hooks.example.test:${port}/`);

    expect(error).toBeInstanceOf(WebhookDestinationBlockedError);
    expect((error as WebhookDestinationBlockedError).address).toBe('127.0.0.1');
    expect(connected).toBe(false);

    const meta = new HttpWebhookTransport({
      allowHttp: true,
      allowPrivateNetworks: true,
      allowedAddresses: [],
      lookup: async () => [{ address: 'fd00:ec2::254' }],
    });

    expect(await blockedSend(meta, 'http://evil.example.test/')).toBeInstanceOf(
      WebhookDestinationBlockedError,
    );
  });

  test('connects to the checked IP itself, so a rebinding answer is never used', async () => {
    const seen: string[] = [];
    const port = serve((req) => {
      seen.push(req.headers.get('host')!);

      return new Response('pong');
    });
    const answers = [[{ address: '127.0.0.1' }], [{ address: '169.254.169.254' }]];
    let lookups = 0;
    const t = new HttpWebhookTransport({
      allowHttp: true,
      allowPrivateNetworks: true,
      allowedAddresses: [],
      lookup: async () => answers[Math.min(lookups++, 1)]!,
    });
    const res = await t.send(request(`http://rebind.example.test:${port}/hook`), opts());

    expect(res.status).toBe(200);
    expect(res.body).toBe('pong');
    expect(lookups).toBe(1); // one resolution, checked, then dialled by IP
    expect(seen).toEqual([`rebind.example.test:${port}`]); // the Host header keeps the name
    // The next attempt resolves again and is checked again: now blocked.
    expect(await blockedSend(t, `http://rebind.example.test:${port}/hook`)).toBeInstanceOf(
      WebhookDestinationBlockedError,
    );
  });

  test('redirects are never followed: the 3xx is the response', async () => {
    let followed = false;
    const target = serve(() => {
      followed = true;

      return new Response('secret');
    });
    const port = serve(() => Response.redirect(`http://127.0.0.1:${target}/`, 302));
    const t = new HttpWebhookTransport({
      allowHttp: true,
      allowPrivateNetworks: true,
      allowedAddresses: [],
    });
    const res = await t.send(request(`http://127.0.0.1:${port}/`), opts());

    expect(res.status).toBe(302);
    expect(followed).toBe(false);
  });

  test('reads at most maxResponseSize bytes of the response', async () => {
    const port = serve(() => new Response('x'.repeat(1_000_000)));
    const t = new HttpWebhookTransport({
      allowHttp: true,
      allowPrivateNetworks: true,
      allowedAddresses: [],
    });
    const res = await t.send(request(`http://127.0.0.1:${port}/`), opts());

    expect(res.body).toBe('x'.repeat(16));
  });

  test('the IPv6 loopback is dialled in brackets when allowed', async () => {
    let server: Server<unknown>;

    try {
      server = Bun.serve({ hostname: '::1', port: 0, fetch: () => new Response('six') });
    } catch {
      return; // no IPv6 loopback on this host
    }

    servers.push(server);
    const t = new HttpWebhookTransport({
      allowHttp: true,
      allowPrivateNetworks: true,
      allowedAddresses: [],
    });
    const res = await t.send(request(`http://[::1]:${server.port}/`), opts());

    expect(res.body).toBe('six');
  });

  test('endpoint URLs are checked when saved, with a 400 error', async () => {
    const { UrlPolicy } = await import('../packages/webhooks/src/security/url-policy');
    const policy = new UrlPolicy({
      allowHttp: false,
      allowPrivateNetworks: false,
      allowedAddresses: [],
    });

    expect(policy.check('https://hooks.example.com/a?b=1')).toBe('https://hooks.example.com/a?b=1');

    for (const url of ['https://example.com/#frag', 'https://10.0.0.1/', 'notaurl', ''])
      expect(() => policy.check(url)).toThrow(InvalidWebhookEndpointError);

    expect(new InvalidWebhookEndpointError('x').status).toBe(400);
  });
});
