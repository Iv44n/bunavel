// Regressions: exact catalogs win over likely ones, script matching for region-named
// catalogs, formatting locales reduced to language-script-region with an LRU cache, the
// GraphQL endpoint's own RouteInfo stamped with its app, and the watcher's restarts.
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel, Module, type Application } from 'bunavel';
import {
  Context,
  GraphQLModule,
  Query,
  Resolver,
  defineLoader,
  type GraphQLContext,
} from 'bunavel/graphql';
import { createClient } from 'graphql-ws';
import { FileLoader, I18nModule, t } from 'bunavel/i18n';
import { closeI18n, i18nContext, warnings } from './fixtures/i18n';
import { gql } from './fixtures/graphql';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await closeI18n();

  while (apps.length) await apps.pop()!.close();

  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const until = async (fn: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;

  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(20);
  }
};

describe('matching', () => {
  test('an exact catalog wins over a regional one registered first; und matches nothing', async () => {
    const { i18n: s } = await i18nContext({
      translations: { 'en-US': { k: 'en-US' }, en: { k: 'en' }, fr: { k: 'fr' } },
    });
    const k = (lang: string) => s.t('k', { lang });

    expect(k('en')).toBe('en');
    expect(k('en-US')).toBe('en-US');
    expect(k('en-GB')).toBe('en');
    expect(s.translator('und').lang).toBe('en'); // the fallback language
    expect(s.translator('und-FR').locale).not.toBe('fr');
  });

  test('without a bare catalog, en reaches en-US (likely form) and und still matches nothing', async () => {
    const { i18n: s } = await i18nContext({
      fallbackLanguage: 'fr',
      translations: { 'en-US': { k: 'en-US' }, fr: { k: 'fr' } },
    });

    expect(s.t('k', { lang: 'en' })).toBe('en-US');
    expect(s.t('k', { lang: 'und' })).toBe('fr');
  });

  test('region-named catalogs match by script: zh-HK and zh-MO reach zh-TW, zh-SG reaches zh-CN', async () => {
    const { i18n: s } = await i18nContext({
      fallbackLanguage: 'zh-CN',
      translations: { 'zh-CN': { k: 'zh-CN' }, 'zh-TW': { k: 'zh-TW' } },
    });
    const k = (lang: string) => s.t('k', { lang });

    expect(k('zh-HK')).toBe('zh-TW');
    expect(k('zh-MO')).toBe('zh-TW');
    expect(k('zh-Hant')).toBe('zh-TW');
    expect(k('zh-SG')).toBe('zh-CN');
    expect(k('zh')).toBe('zh-CN');
  });

  test("a bare language doesn't fall back to a longer tag", async () => {
    const { i18n: s } = await i18nContext({
      translations: { en: { a: 'en a' }, 'en-Latn': { a: 'latn a', b: 'latn b' } },
    });

    // en's chain is [en]: en-Latn's b is not reachable from en.
    expect(s.t('b', { lang: 'en' })).toBe('b');
    expect(s.t('a', { lang: 'en-Latn' })).toBe('latn a');
  });
});

describe('scripts', () => {
  test('a bare catalog in another script loses to one in the request script', async () => {
    const { i18n: s } = await i18nContext({
      fallbackLanguage: 'zh',
      translations: { 'zh-TW': { k: 'zh-TW' }, zh: { k: 'zh' } },
    });
    const k = (lang: string) => s.t('k', { lang });

    expect(k('zh-HK')).toBe('zh-TW');
    expect(k('zh-MO')).toBe('zh-TW');
    expect(k('zh-Hant-HK')).toBe('zh-TW');
    expect(k('zh-CN')).toBe('zh');
    expect(k('zh')).toBe('zh');
  });

  test('a script subtag that is the likely one is dropped: en-Latn-GB reaches en-GB', async () => {
    const { i18n: s } = await i18nContext({
      translations: { en: { k: 'en' }, 'en-GB': { k: 'en-GB' } },
    });

    expect(s.t('k', { lang: 'en-Latn-GB' })).toBe('en-GB');
    expect(s.t('k', { lang: 'en-Latn' })).toBe('en');
  });

  test("a fallback chain doesn't cross scripts: sr-Latn doesn't fall back to (Cyrillic) sr", async () => {
    const { i18n: s } = await i18nContext({
      translations: { en: { a: 'en a' }, sr: { a: 'ср а' }, 'sr-Latn': {}, 'sr-Cyrl-RS': {} },
    });

    expect(s.t('a', { lang: 'sr-Latn' })).toBe('en a');
    expect(s.t('a', { lang: 'sr-Cyrl-RS' })).toBe('ср а');
  });
});

describe('formatting locale', () => {
  test('extensions and variants never reach Intl: no -u-nu- digits, no -u-ca- calendar', async () => {
    const at = new Date(Date.UTC(2026, 2, 14, 12));
    const { i18n: s } = await i18nContext({
      translations: { en: { m: '{n, number} {d, date, long}' } },
    });
    const plain = s.t('m', { lang: 'en-GB', args: { n: 1234, d: at } });

    expect(s.t('m', { lang: 'en-GB-u-nu-arab-ca-islamic', args: { n: 1234, d: at } })).toBe(plain);
    expect(s.t('m', { lang: 'en-GB-oxendict-x-private', args: { n: 1234, d: at } })).toBe(plain);
    expect(s.translator('en-GB-u-nu-arab-x-a').locale).toBe('en-GB');
    expect(s.translator('en-Latn-GB-u-ca-roc').locale).toBe('en-Latn-GB');
  });

  test('private-use tags share one formatter; the cache evicts least recently used', async () => {
    const { i18n: s } = await i18nContext({ translations: { en: { m: '{n, number}' } } });

    for (let i = 0; i < 500; i++) s.t('m', { lang: `en-GB-x-a${i}`, args: { n: 1 } });

    const runtime = Reflect.get(s, 'runtime') as object;
    const formatters = Reflect.get(runtime, 'formatters') as { cachedLocales: string[] };

    expect(formatters.cachedLocales).toEqual(['en-GB']);
    // LRU: a locale used again survives others filling the cache.
    const regions = ['US', 'AU', 'CA', 'IE', 'NZ', 'ZA', 'IN', 'SG', 'PH', 'NG', 'KE', 'JM'];

    for (let i = 0; i < 200; i++) {
      s.t('m', { lang: `en-${regions[i % regions.length]}`, args: { n: 1 } });
      s.t('m', { lang: 'en-GB', args: { n: 1 } });
    }

    expect(formatters.cachedLocales).toContain('en-GB');
  });
});

describe('the GraphQL endpoint', () => {
  test("its RouteInfo carries the app over HTTP and WebSocket: batches use the request's app, not the newest", async () => {
    const labels = defineLoader(async (ids: string[]) => ids.map((id) => `${t('who')}:${id}`));

    @Resolver()
    class R {
      @Query(() => String)
      @Context()
      who(context: GraphQLContext) {
        // A DataLoader batch runs under the endpoint's HTTP Context (the upgrade's over WebSocket).
        return context.loader(labels).load('x');
      }
      @Query(() => Boolean)
      @Context()
      stamped(context: GraphQLContext): boolean {
        return (context.http.route as { app?: object }).app !== undefined;
      }
    }

    const make = async (who: string) => {
      @Module({
        imports: [
          GraphQLModule.forRoot({ subscriptions: true }),
          I18nModule.forRoot({ fallbackLanguage: 'en', translations: { en: { who } } }),
        ],
        providers: [R],
      })
      class Root {}
      const app = await Bunavel.create(Root);

      apps.push(app);

      return app;
    };

    const a = await make('A');

    await make('B');
    expect((await gql(a, '{ who stamped }')).body.data).toEqual({ who: 'A:x', stamped: true });
    const server = await listenLocal(a);
    const client = createClient({
      url: `ws://${server.hostname}:${server.port}/graphql`,
      webSocketImpl: WebSocket,
      retryAttempts: 0,
      lazy: true,
    });

    try {
      const result = await client.iterate({ query: '{ who stamped }' }).next();

      expect(result.value).toEqual({ data: { who: 'A:x', stamped: true } });
    } finally {
      await client.dispose();
    }
  });
});

describe('the watcher', () => {
  test('a stat error while polling (EACCES) is a reported failure, not an uncaught exception', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bunavel-i18n-conv-'));

    dirs.push(root);
    const parent = join(root, 'p');
    const locales = join(parent, 'locales');

    await mkdir(locales, { recursive: true });
    await writeFile(join(locales, 'en.json'), '{"hi":"Hello"}');
    const log = warnings();
    const { i18n: s } = await i18nContext({
      translations: undefined,
      logger: log.logger,
      loader: new FileLoader({ path: locales, watch: true, debounceMs: 10, watchRetryMs: 20 }),
    });

    await chmod(parent, 0o000);

    try {
      await until(() => log.seen.some((m) => m.includes('watching the catalogs failed')));
      await Bun.sleep(300);
      expect(log.seen.filter((m) => m.includes('watching the catalogs failed'))).toHaveLength(1);
    } finally {
      await chmod(parent, 0o755);
    }

    expect(s.t('hi')).toBe('Hello');
    await writeFile(join(locales, 'en.json'), '{"hi":"Again"}');
    await until(() => s.t('hi') === 'Again', 8000);
  });

  test('a deleted locales directory is reported once, retried with backoff, and picked up when back', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bunavel-i18n-conv-'));

    dirs.push(root);
    const locales = join(root, 'locales');

    await mkdir(locales);
    await writeFile(join(locales, 'en.json'), '{"hi":"Hello"}');
    const log = warnings();
    const { i18n: s } = await i18nContext({
      translations: undefined,
      logger: log.logger,
      loader: new FileLoader({ path: locales, watch: true, debounceMs: 10, watchRetryMs: 20 }),
    });

    await Bun.sleep(1100); // FSEvents starts asynchronously
    await rm(locales, { recursive: true, force: true });
    await until(() => log.seen.some((m) => m.includes('watching the catalogs failed')));
    await Bun.sleep(400); // several retries while it is gone
    expect(log.seen.filter((m) => m.includes('watching the catalogs failed'))).toHaveLength(1);
    expect(s.t('hi')).toBe('Hello');
    await mkdir(locales);
    await writeFile(join(locales, 'en.json'), '{"hi":"Back"}');
    await until(() => s.t('hi') === 'Back', 8000);
  });
});
