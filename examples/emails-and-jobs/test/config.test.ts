import { describe, expect, test } from 'bun:test';
import { Test } from 'bunavel/testing';
import { APP_URL, UNSUBSCRIBE_SECRET } from '../src/app.constants';
import { appConfig, mailTransport } from '../src/config';
import { UnsubscribeLinks } from '../src/users/unsubscribe-links';
import { SECRET } from './helpers';

const production = {
  NODE_ENV: 'production',
  APP_URL: 'https://acme.example',
  UNSUBSCRIBE_SECRET: 'a'.repeat(40),
  RESEND_API_KEY: 're_test',
};

describe('appConfig', () => {
  test('development has defaults and prints mail', () => {
    const config = appConfig({});

    expect(config.appUrl).toBe('http://localhost:3000');
    expect(mailTransport(config).name).toBe('log');
  });

  test('production sends through Resend', () => {
    expect(mailTransport(appConfig(production)).name).toBe('resend');
  });

  test.each(['APP_URL', 'UNSUBSCRIBE_SECRET', 'RESEND_API_KEY'])(
    'production refuses to start without %s',
    (name) => {
      expect(() => appConfig({ ...production, [name]: '' })).toThrow(`${name} must be set`);
    },
  );

  test('a short unsubscribe secret is refused', () => {
    expect(() => appConfig({ UNSUBSCRIBE_SECRET: 'short' })).toThrow('32+ characters');
  });
});

describe('UnsubscribeLinks', () => {
  async function links(secret = SECRET) {
    const app = await Test.createTestingModule({
      providers: [
        { provide: APP_URL, useValue: 'http://acme.test' },
        { provide: UNSUBSCRIBE_SECRET, useValue: secret },
        UnsubscribeLinks,
      ],
    }).compile();

    return app.get(UnsubscribeLinks);
  }

  const tokenOf = (url: string) => new URL(url).searchParams.get('token')!;

  test('a link verifies for its own user only', async () => {
    const signer = await links();
    const token = tokenOf(signer.url(7));

    expect(signer.verify(token)).toBe(7);
    // The same signature with another user id.
    expect(signer.verify(token.replace(/^7\./, '8.'))).toBeNull();
    expect(signer.verify('7.' + 'A'.repeat(43))).toBeNull();
    expect(signer.verify('nonsense')).toBeNull();
  });

  test('a link signed with another secret is refused', async () => {
    const other = await links('another-secret-another-secret-another');

    expect((await links()).verify(tokenOf(other.url(7)))).toBeNull();
  });
});
