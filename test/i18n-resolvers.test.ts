import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  Injectable,
  Module,
  UseGuards,
  inject,
  type Application,
  type CanActivate,
  type Context,
  type Ctx,
} from 'bunavel';
import {
  AcceptLanguageResolver,
  CookieResolver,
  HeaderResolver,
  I18nModule,
  I18nService,
  QueryResolver,
  UserResolver,
  currentLanguage,
  i18n,
  parseAcceptLanguage,
  t,
  type I18nModuleOptions,
} from 'bunavel/i18n';

const translations = {
  en: { hi: 'Hello', who: 'Hello, {name}' },
  'en-US': { hi: 'Howdy' },
  fr: { hi: 'Bonjour', who: 'Bonjour, {name}' },
  de: { hi: 'Hallo' },
  'pt-BR': { hi: 'Olá' },
};

// Counts resolver runs: the language is resolved once per call, and never for a call that
// doesn't translate.
const runs = { count: 0 };

@Injectable()
class Greeter {
  private readonly i18n = inject(I18nService);
  // No context passed: the call's language comes from the call context.
  hello(): string {
    return this.i18n.t('hi');
  }
}

class SetUser implements CanActivate<Context> {
  canActivate(ctx: Context) {
    const locale = ctx.headers.get('x-user-locale');

    if (locale) ctx.user = { id: 1, locale } as never;

    return true;
  }
}

@Controller('/')
class Pages {
  private readonly greeter = inject(Greeter);
  private readonly i18n = inject(I18nService);

  @Get('/hi')
  @UseGuards(SetUser)
  hi() {
    return { text: this.greeter.hello(), again: this.greeter.hello(), lang: this.i18n.language };
  }

  @Get('/ctx')
  ctx(ctx: Ctx<'/ctx'>) {
    return {
      text: i18n(ctx).t('who', { args: { name: 'Ada' } }),
      lang: i18n(ctx).lang,
      free: t('hi'),
    };
  }

  @Get('/later')
  async later() {
    await Bun.sleep(5);
    await Promise.resolve();

    return { text: this.i18n.t('hi'), lang: currentLanguage() };
  }

  @Get('/set')
  set() {
    const before = this.i18n.t('hi');

    this.i18n.setLanguage('de-AT');

    return { before, after: this.i18n.t('hi') };
  }

  @Get('/none')
  none() {
    return { ok: true };
  }
}

let app: Application | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  runs.count = 0;
});

async function make(resolvers: I18nModuleOptions['resolvers']) {
  @Module({
    imports: [I18nModule.forRoot({ fallbackLanguage: 'en', translations, resolvers })],
    controllers: [Pages],
    providers: [Greeter],
  })
  class Root {}
  app = await Bunavel.create(Root);

  return app;
}

const counted = (r: (ctx: object) => string | undefined) => (ctx: object) => {
  runs.count++;

  return r(ctx);
};

const json = async (path: string, headers?: Record<string, string>) =>
  (await (await app!.handle(path, { headers })).json()) as Record<string, string>;

describe('i18n resolvers', () => {
  test('parseAcceptLanguage: q-values, order, junk dropped', () => {
    expect(parseAcceptLanguage('fr-CH, fr;q=0.9, en;q=0.8, de;q=0.7, *;q=0.5')).toEqual([
      'fr-CH',
      'fr',
      'en',
      'de',
    ]);
    expect(parseAcceptLanguage('de;q=0.5, en;q=1, fr')).toEqual(['en', 'fr', 'de']);
    expect(parseAcceptLanguage('en;q=0, fr;q=abc, <script>, es')).toEqual(['es']);
    expect(parseAcceptLanguage('')).toEqual([]);
    expect(parseAcceptLanguage(null)).toEqual([]);
    expect(parseAcceptLanguage('a,'.repeat(10_000)).length).toBeLessThanOrEqual(32);
  });

  test('query parameter, first of its names', async () => {
    await make([new QueryResolver(['lang', 'locale'])]);
    expect((await json('/hi?lang=fr')).text).toBe('Bonjour');
    expect((await json('/hi?locale=de')).text).toBe('Hallo');
    expect((await json('/hi?lang=xx')).text).toBe('Hello');
    expect((await json('/hi')).lang).toBe('en');
  });

  test('Accept-Language: q-values, region fallback (en-GB to en), base to region (pt to pt-BR)', async () => {
    await make([new AcceptLanguageResolver()]);
    expect((await json('/hi', { 'accept-language': 'en-GB,en;q=0.9' })).lang).toBe('en');
    expect((await json('/hi', { 'accept-language': 'en-US' })).text).toBe('Howdy');
    expect((await json('/hi', { 'accept-language': 'es, de;q=0.5, fr;q=0.8' })).text).toBe(
      'Bonjour',
    );
    expect((await json('/hi', { 'accept-language': 'fr-CH' })).text).toBe('Bonjour');
    expect((await json('/hi', { 'accept-language': 'pt' })).lang).toBe('pt-BR');
    expect((await json('/hi', { 'accept-language': 'zh, ja' })).lang).toBe('en');
  });

  test('a custom header, a cookie, a function, the user', async () => {
    await make([
      new UserResolver(),
      new HeaderResolver('x-lang'),
      new CookieResolver('lang'),
      (ctx) => ((ctx as Ctx).headers.get('x-tenant') === 'acme' ? 'de' : undefined),
    ]);
    expect((await json('/hi', { 'x-lang': 'fr' })).text).toBe('Bonjour');
    expect((await json('/hi', { cookie: 'a=1; lang=de' })).text).toBe('Hallo');
    expect((await json('/hi', { 'x-tenant': 'acme' })).text).toBe('Hallo');
    // The user's preference comes first here, over the header.
    expect((await json('/hi', { 'x-user-locale': 'fr-FR', 'x-lang': 'de' })).text).toBe('Bonjour');
    expect((await json('/hi', { 'x-lang': 'nope', cookie: 'lang=fr' })).text).toBe('Bonjour');
  });

  test('UserResolver with a function of the user', async () => {
    await make([new UserResolver((user: { locale: string }) => user.locale.split('/'))]);
    expect((await json('/hi', { 'x-user-locale': 'xx/de' })).text).toBe('Hallo');
  });

  test('resolved once per request, lazily: never for a route that does not translate', async () => {
    await make([counted((ctx) => (ctx as Ctx).headers.get('x-lang') ?? undefined)]);
    const body = await json('/hi', { 'x-lang': 'fr' });

    expect(body).toEqual({ text: 'Bonjour', again: 'Bonjour', lang: 'fr' });
    expect(runs.count).toBe(1);
    await json('/none', { 'x-lang': 'fr' });
    expect(runs.count).toBe(1);
  });

  test('i18n(ctx), t() and currentLanguage() without injection; awaits keep the language', async () => {
    await make([new QueryResolver()]);
    expect(await json('/ctx?lang=fr')).toEqual({
      text: 'Bonjour, Ada',
      lang: 'fr',
      free: 'Bonjour',
    });
    expect(await json('/later?lang=de')).toEqual({ text: 'Hallo', lang: 'de' });
  });

  test('setLanguage() changes the rest of the call', async () => {
    await make([new QueryResolver()]);
    expect(await json('/set?lang=fr')).toEqual({ before: 'Bonjour', after: 'Hallo' });
  });

  test('concurrent requests keep their own language', async () => {
    await make([new QueryResolver()]);
    const langs = ['fr', 'de', 'en', 'pt-BR'];
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => json(`/later?lang=${langs[i % 4]}`)),
    );

    results.forEach((r, i) => expect(r.lang).toBe(langs[i % 4]!));
  });

  test('outside any call: the fallback language', async () => {
    await make([new QueryResolver()]);
    const service = app!.get(I18nService);

    expect(service.language).toBe('en');
    expect(service.t('hi')).toBe('Hello');
    expect(() => service.setLanguage('fr')).toThrow(/runInLanguage/);
    expect(service.run('fr', () => service.t('hi'))).toBe('Bonjour');
  });
});
