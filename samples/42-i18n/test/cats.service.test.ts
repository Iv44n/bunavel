import { describe, expect, test } from 'bun:test';
import { I18nModule, I18nService, runInLanguage } from 'bunavel/i18n';
import { Test } from 'bunavel/testing';
import { CatsService } from '../src/cats/cats.service';

describe('CatsService (unit)', () => {
  test('outside a request it uses the fallback language, or the one runInLanguage() sets', async () => {
    // In-memory catalogs instead of the locales directory.
    await using app = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'en',
          translations: {
            en: { cats: { created: '{name} joined' } },
            fr: { cats: { created: '{name} est arrivé' } },
          },
          warnMissing: false,
        }),
      ],
      providers: [CatsService],
    }).compile();
    const cats = app.get(CatsService);

    expect(cats.create({ name: 'Tom', age: 3 }).message).toBe('Tom joined');
    expect(
      await runInLanguage('fr', async () => cats.create({ name: 'Félix', age: 1 }).message),
    ).toBe('Félix est arrivé');
    // A translator bound to one language, for jobs and mail templates.
    expect(
      app
        .get(I18nService)
        .translator('fr')
        .t('cats.created', { args: { name: 'Ada' } }),
    ).toBe('Ada est arrivé');
  });
});
