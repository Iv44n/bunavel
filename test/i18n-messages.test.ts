import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, InjectionToken, Module } from 'bunavel';
import { I18nModule, I18nService } from 'bunavel/i18n';
import { closeI18n, i18nContext, warnings } from './fixtures/i18n';

afterEach(closeI18n);

describe('i18n messages', () => {
  test('interpolation, plain text, nested keys', async () => {
    const { i18n } = await i18nContext();

    expect(i18n.t('greeting', { args: { name: 'Ada' } })).toBe('Hello, Ada!');
    expect(i18n.t('greeting', { lang: 'fr', args: { name: 'Ada' } })).toBe('Bonjour, Ada !');
    expect(i18n.t('plain')).toBe('Plain text');
    expect(i18n.t('nested.deep.key', { args: { where: 'the sea' } })).toBe('Deep in the sea');
    // A missing argument shows, rather than hiding.
    expect(i18n.t('greeting')).toBe('Hello, {name}!');
    expect(i18n.t('greeting', { args: { name: 0 } })).toBe('Hello, 0!');
  });

  test('plural: =n, Intl.PluralRules categories, #, offset', async () => {
    const { i18n } = await i18nContext({
      translations: {
        en: {
          items: '{count, plural, =0 {No items} one {# item} other {# items}}',
          guests:
            '{n, plural, offset:1 =0 {nobody} =1 {{host}} one {{host} and # other} other {{host} and # others}}',
        },
        pl: { files: '{n, plural, one {# plik} few {# pliki} many {# plików} other {# pliku}}' },
        ar: {
          n: '{n, plural, zero {zero} one {one} two {two} few {few} many {many} other {other}}',
        },
      },
    });

    expect(i18n.t('items', { args: { count: 0 } })).toBe('No items');
    expect(i18n.t('items', { args: { count: 1 } })).toBe('1 item');
    expect(i18n.t('items', { args: { count: 1234 } })).toBe('1,234 items');
    expect(i18n.t('items', { args: { count: '3' } })).toBe('3 items');
    const pl = (n: number) => i18n.t('files', { lang: 'pl', args: { n } });

    expect([1, 2, 5, 22, 25, 1.5].map(pl)).toEqual([
      '1 plik',
      '2 pliki',
      '5 plików',
      '22 pliki',
      '25 plików',
      '1,5 pliku',
    ]);
    const ar = (n: number) => i18n.t('n', { lang: 'ar', args: { n } });

    expect([0, 1, 2, 3, 11, 100].map(ar)).toEqual(['zero', 'one', 'two', 'few', 'many', 'other']);
    const g = (n: number) => i18n.t('guests', { args: { n, host: 'Ada' } });

    expect([0, 1, 2, 3].map(g)).toEqual(['nobody', 'Ada', 'Ada and 1 other', 'Ada and 2 others']);
  });

  test('selectordinal and select (with # from the enclosing plural)', async () => {
    const { i18n } = await i18nContext({
      translations: {
        en: {
          place: '{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}',
          they: '{g, select, female {She} male {He} other {They}} replied',
          mixed:
            '{n, plural, one {{g, select, female {her # cat} other {their # cat}}} other {{g, select, female {her # cats} other {their # cats}}}}',
        },
      },
    });
    const place = (n: number) => i18n.t('place', { args: { n } });

    expect([1, 2, 3, 4, 11, 21, 102].map(place)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '21st',
      '102nd',
    ]);
    expect(i18n.t('they', { args: { g: 'female' } })).toBe('She replied');
    expect(i18n.t('they', { args: { g: 'male' } })).toBe('He replied');
    expect(i18n.t('they', { args: { g: 'x' } })).toBe('They replied');
    expect(i18n.t('they')).toBe('They replied');
    expect(i18n.t('mixed', { args: { n: 1, g: 'female' } })).toBe('her 1 cat');
    expect(i18n.t('mixed', { args: { n: 4, g: 'n' } })).toBe('their 4 cats');
  });

  test('number and date through Intl, in the language asked for, with named formats', async () => {
    const { i18n } = await i18nContext({
      formats: {
        number: { money: { style: 'currency', currency: 'EUR' } },
        date: { day: { weekday: 'long', timeZone: 'UTC' } },
      },
      translations: {
        en: {
          n: '{v, number}',
          int: '{v, number, integer}',
          pct: '{v, number, percent}',
          usd: '{v, number, currency/USD}',
          eur: '{v, number, ::currency/EUR}',
          money: '{v, number, money}',
          d: '{d, date, long}',
          day: '{d, date, day}',
          time: '{d, time, short}',
        },
        de: {
          n: '{v, number}',
          money: '{v, number, money}',
          d: '{d, date, long}',
        },
      },
    });
    const at = new Date(Date.UTC(2026, 2, 14, 12, 0));

    expect(i18n.t('n', { args: { v: 1234.5 } })).toBe('1,234.5');
    expect(i18n.t('n', { lang: 'de', args: { v: 1234.5 } })).toBe('1.234,5');
    expect(i18n.t('int', { args: { v: 2.6 } })).toBe('3');
    expect(i18n.t('pct', { args: { v: 0.25 } })).toBe('25%');
    expect(i18n.t('usd', { args: { v: 9.5 } })).toBe('$9.50');
    expect(i18n.t('eur', { args: { v: 9.5 } })).toBe('€9.50');
    expect(i18n.t('money', { lang: 'de', args: { v: 9.5 } })).toBe('9,50 €');
    expect(i18n.t('n', { args: { v: 12345678901234567890n } })).toBe('12,345,678,901,234,567,890');
    expect(i18n.t('d', { args: { d: at } })).toBe(
      new Intl.DateTimeFormat('en', { dateStyle: 'long' }).format(at),
    );
    expect(i18n.t('d', { lang: 'de', args: { d: at.getTime() } })).toBe(
      new Intl.DateTimeFormat('de', { dateStyle: 'long' }).format(at),
    );
    expect(i18n.t('day', { args: { d: at.toISOString() } })).toBe('Saturday');
    expect(i18n.t('time', { args: { d: at } })).toBe(
      new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(at),
    );
  });

  test('apostrophes quote as in ICU', async () => {
    const { i18n } = await i18nContext({
      translations: {
        en: {
          a: "It's {name}'s",
          b: "Use '{name}' literally",
          c: "Two '' quotes",
          d: "{n, plural, other {'#' is # here}}",
        },
      },
    });

    expect(i18n.t('a', { args: { name: 'Ada' } })).toBe("It's Ada's");
    expect(i18n.t('b', { args: { name: 'Ada' } })).toBe('Use {name} literally');
    expect(i18n.t('c')).toBe("Two ' quotes");
    expect(i18n.t('d', { args: { n: 3 } })).toBe('# is 3 here');
  });

  test('a bad message or an unknown style fails at boot, naming the key', async () => {
    await expect(i18nContext({ translations: { en: { x: { y: 'Hi {name' } } } })).rejects.toThrow(
      /bad message "x.y" in "en"/,
    );
    await expect(
      i18nContext({ translations: { en: { p: '{n, plural, one {x}}' } } }),
    ).rejects.toThrow(/"other"/);
    await expect(
      i18nContext({ translations: { en: { p: '{n, number, fancy}' } } }),
    ).rejects.toThrow(/Unknown number style "fancy"/);
    await expect(
      i18nContext({ translations: { en: { p: '{n, plural, lots {x} other {y}}' } } }),
    ).rejects.toThrow(/Unknown plural category "lots"/);
    await expect(i18nContext({ translations: { en: { p: '{n, money}' } } })).rejects.toThrow(
      /Unknown placeholder type/,
    );
  });

  test('fallback chain: lang, then base, then fallbacks, then fallbackLanguage; warned once', async () => {
    const log = warnings();
    const { i18n } = await i18nContext({
      logger: log.logger,
      warnMissing: true,
      fallbacks: { 'pt-BR': 'pt-PT' },
      translations: {
        en: { a: 'en a', b: 'en b', c: 'en c', d: 'en d' },
        fr: { a: 'fr a' },
        'fr-CA': { b: 'fr-CA b' },
        'pt-PT': { c: 'pt c' },
        'pt-BR': { d: 'br d' },
      },
    });

    expect(i18n.t('b', { lang: 'fr-CA' })).toBe('fr-CA b');
    expect(i18n.t('a', { lang: 'fr-CA' })).toBe('fr a'); // its base
    expect(i18n.t('c', { lang: 'fr-CA' })).toBe('en c'); // the fallback language
    expect(i18n.t('c', { lang: 'pt-BR' })).toBe('pt c'); // an explicit step
    expect(i18n.t('a', { lang: 'pt_br' })).toBe('en a');
    expect(i18n.t('d', { lang: 'PT-br' })).toBe('br d');
    expect(i18n.t('a', { lang: 'es' })).toBe('en a'); // unknown language: the fallback
    expect(i18n.t('a', { lang: 'fr-BE' })).toBe('fr a'); // region dropped
    expect(i18n.t('nope')).toBe('nope');
    expect(i18n.t('nope', { defaultValue: 'Default' })).toBe('Default');
    i18n.t('nope');
    i18n.t('c', { lang: 'fr-CA' });
    expect(log.seen).toEqual([
      'i18n: "a" for "fr-CA" answered from "fr"',
      'i18n: "c" for "fr-CA" answered from "en"',
      'i18n: "c" for "pt-BR" answered from "pt-PT"',
      'i18n: "a" for "pt-BR" answered from "en"',
      'i18n: "nope" for "en" missing in every fallback language',
    ]);
  });

  test('missingKey, has(), keys(), warnMissing off', async () => {
    const log = warnings();
    const { i18n } = await i18nContext({
      logger: log.logger,
      warnMissing: false,
      missingKey: (key, lang) => `[${lang}:${key}]`,
    });

    expect(i18n.t('nope', { lang: 'fr' })).toBe('[fr:nope]');
    expect(i18n.has('greeting')).toBe(true);
    expect(i18n.has('only_en', 'fr')).toBe(true); // through the chain
    expect(i18n.has('nope')).toBe(false);
    expect(i18n.keys()).toContain('nested.deep.key');
    expect(i18n.languages).toEqual(['en', 'fr', 'de']);
    expect(log.seen).toEqual([]);
  });

  test('a fallback language without a catalog fails at boot; loader and translations together too', async () => {
    await expect(i18nContext({ fallbackLanguage: 'es' })).rejects.toThrow(/fallback language "es"/);
    await expect(
      i18nContext({ loader: { load: () => ({}) }, translations: { en: {} } }),
    ).rejects.toThrow(/either loader or translations/);
  });

  test('translator(): bound to a language, for templates and jobs', async () => {
    const { i18n } = await i18nContext();
    const fr = i18n.translator('fr-FR');

    expect(fr.lang).toBe('fr');
    expect(fr.t('items', { args: { count: 2 } })).toBe('2 articles');
    expect(fr.has('only_en')).toBe(true);
    expect(i18n.translator().lang).toBe('en');
  });

  test('forRootAsync: options from another provider', async () => {
    const LANGS = new InjectionToken<{ default: string }>('LANGS');

    @Module({ providers: [{ provide: LANGS, useValue: { default: 'fr' } }], exports: [LANGS] })
    class Config {}
    @Module({
      imports: [
        I18nModule.forRootAsync({
          imports: [Config],
          inject: [LANGS],
          useFactory: async (langs: { default: string }) => ({
            fallbackLanguage: langs.default,
            translations: { en: { hi: 'Hello' }, fr: { hi: 'Bonjour' } },
          }),
        }),
      ],
    })
    class Root {}
    const app = await Bunavel.createApplicationContext(Root);

    try {
      expect(app.get(I18nService).t('hi')).toBe('Bonjour');
    } finally {
      await app.close();
    }
  });
});
