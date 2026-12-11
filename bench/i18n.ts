// bunavel/i18n: t() ops/s by message kind and by how the language is found, and what a
// route pays for translating (none, once, ten times) through app.handle().
//
//   bun bench/i18n.ts
//   N=2000000 bun bench/i18n.ts
import { Bunavel, Controller, Get, Module, inject } from 'bunavel';
import { AcceptLanguageResolver, I18nModule, I18nService, QueryResolver } from 'bunavel/i18n';

const N = Number(process.env.N ?? 1_000_000);

async function rate(label: string, n: number, run: () => unknown): Promise<number> {
  const isAsync = run() instanceof Promise;

  for (let i = 0; i < Math.min(n, 10_000); i++) await run(); // warm up

  const start = Bun.nanoseconds();

  if (isAsync) for (let i = 0; i < n; i++) await run();
  else for (let i = 0; i < n; i++) run();

  const ms = (Bun.nanoseconds() - start) / 1e6;
  const perSec = Math.round(n / (ms / 1000));

  console.error(`${label.padEnd(48)} ${perSec.toLocaleString().padStart(14)} ops/s`);

  return perSec;
}

const translations = {
  en: {
    plain: 'Welcome back',
    hello: 'Hello, {name}!',
    items: '{count, plural, =0 {No items} one {# item} other {# items}}',
    total: 'Total: {amount, number, currency/USD}',
    nested: { deep: { key: 'Deep {x}' } },
  },
  fr: {
    plain: 'Bon retour',
    hello: 'Bonjour, {name} !',
    items: '{count, plural, =0 {Aucun article} one {# article} other {# articles}}',
    total: 'Total : {amount, number, currency/EUR}',
  },
};

@Controller('/')
class Pages {
  private readonly i18n = inject(I18nService);
  @Get('/none')
  none() {
    return 'ok';
  }
  @Get('/one')
  one() {
    return this.i18n.t('plain');
  }
  @Get('/ten')
  ten() {
    let out = '';

    for (let i = 0; i < 10; i++) out = this.i18n.t('hello', { args: { name: 'Ada' } });

    return out;
  }
}

@Module({
  imports: [
    I18nModule.forRoot({
      fallbackLanguage: 'en',
      translations,
      warnMissing: false,
      resolvers: [new QueryResolver(), new AcceptLanguageResolver()],
    }),
  ],
  controllers: [Pages],
})
class Root {}

const app = await Bunavel.create(Root);
const i18n = app.get(I18nService);

console.error('# t(), outside a call (the fallback language)');
await rate('plain text', N, () => i18n.t('plain'));
await rate('nested key', N, () => i18n.t('nested.deep.key', { args: { x: 1 } }));
await rate('{name} interpolation', N, () => i18n.t('hello', { args: { name: 'Ada' } }));
await rate('plural', N, () => i18n.t('items', { args: { count: 3 } }));
await rate('number (currency)', N, () => i18n.t('total', { args: { amount: 12.5 } }));
await rate('missing key (fallback chain to the key)', N, () => i18n.t('missing.key'));

console.error('# how the language is found');
await rate('{ lang: "fr" }', N, () => i18n.t('plain', { lang: 'fr' }));
await rate('{ lang: "fr-CA" } (base fallback, cached)', N, () =>
  i18n.t('plain', { lang: 'fr-CA' }),
);
await i18n.run('fr', () => rate('runInLanguage("fr")', N, () => i18n.t('plain')));
const fr = i18n.translator('fr');

await rate('translator("fr").t()', N, () => fr.t('plain'));
await rate('plural, translator("fr")', N, () => fr.t('items', { args: { count: 3 } }));

console.error('# a route: none, one, ten t() calls (app.handle, Accept-Language: fr-FR)');
const headers = { 'accept-language': 'fr-FR,fr;q=0.9,en;q=0.8' };
const R = Math.max(20_000, N / 20);

await rate('GET /none', R, () => app.handle('/none', { headers }));
await rate('GET /one', R, () => app.handle('/one', { headers }));
await rate('GET /ten', R, () => app.handle('/ten', { headers }));

await app.close();
