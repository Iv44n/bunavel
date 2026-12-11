import { Bunavel, Module } from 'bunavel';
import { I18nModule, I18nService, type I18nModuleOptions } from 'bunavel/i18n';

export const en = {
  greeting: 'Hello, {name}!',
  plain: 'Plain text',
  items: '{count, plural, =0 {No items} one {# item} other {# items}}',
  nested: { deep: { key: 'Deep in {where}' } },
  only_en: 'Only in English',
  validation: {
    too_small: 'Too small',
    too_small_string:
      '{field} needs at least {minimum, plural, one {# character} other {# characters}}',
    invalid_type: '{field} is invalid',
  },
  errors: { name_short: 'The name is too short ({minimum})' },
} as const;

export const fr = {
  greeting: 'Bonjour, {name} !',
  items: '{count, plural, =0 {Aucun article} one {# article} other {# articles}}',
  nested: { deep: { key: 'Au fond de {where}' } },
  validation: {
    too_small_string:
      '{field} : au moins {minimum, plural, one {# caractère} other {# caractères}}',
  },
  errors: { name_short: 'Le nom est trop court ({minimum})' },
};

export const de = { greeting: 'Hallo, {name}!' };

export const enGB = { colour: 'colour' };

/** Captures warnings instead of printing them. */
export function warnings(): { logger: { warn(m: string): void }; seen: string[] } {
  const seen: string[] = [];

  return { logger: { warn: (m: string) => seen.push(m) }, seen };
}

const opened: Array<{ close(): Promise<void> }> = [];

/** A booted app context with I18nModule and its service. */
export async function i18nContext(options: Partial<I18nModuleOptions> = {}) {
  @Module({
    imports: [
      I18nModule.forRoot({
        fallbackLanguage: 'en',
        translations: { en, fr, de },
        warnMissing: false,
        ...options,
      }),
    ],
  })
  class Root {}
  const app = await Bunavel.createApplicationContext(Root);

  opened.push(app);

  return { app, i18n: app.get(I18nService) };
}

export async function closeI18n(): Promise<void> {
  for (const app of opened.splice(0)) await app.close();
}
