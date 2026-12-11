import { afterEach, describe, expect, test } from 'bun:test';
import { Mailer, template, testTransport } from 'bunavel/mail';
import { runInLanguage, t, type Translator } from 'bunavel/i18n';
import { createElement } from 'react';
import { closeI18n, i18nContext } from './fixtures/i18n';

afterEach(closeI18n);

// A template translating with a translator passed as a prop, and one using t() directly.
function Welcome({ tr, name }: { tr: Translator; name: string }) {
  return createElement('p', null, tr.t('greeting', { args: { name } }));
}

function Items({ count }: { count: number }) {
  return createElement('p', null, t('items', { args: { count } }));
}

describe('i18n in mail templates', () => {
  test("the recipient's language: a translator prop, or t() under runInLanguage", async () => {
    const { i18n } = await i18nContext();
    const outbox = testTransport();
    const mailer = new Mailer({ from: 'a@acme.dev', transport: outbox });
    const fr = i18n.translator('fr');

    await mailer.send({
      to: 'ada@example.com',
      subject: fr.t('greeting', { args: { name: 'Ada' } }),
      react: template(Welcome, { tr: fr, name: 'Ada' }),
    });
    expect(outbox.last!.subject).toBe('Bonjour, Ada !');
    expect(outbox.last!.html).toContain('Bonjour, Ada !');
    await runInLanguage('fr', () =>
      mailer.send({ to: 'ada@example.com', subject: 'x', react: template(Items, { count: 3 }) }),
    );
    expect(outbox.last!.html).toContain('3 articles');
  });
});
